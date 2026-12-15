import { regimeDays, regimeOff } from './week.js';
import { candidateProblem, entryInterval, entryTimesValid, indexConfirmed, isOutsideShift, ROLE_TEXT, type ProblemCode } from './rules.js';
import { addDays, dayLabel, fmtDate, isSaturday, overlaps, sundayOf, weekdayOf } from './time.js';
import type { AssignRole, Bus, ConfirmedWork, Entry, Line, Person, Service, Settings } from './types.js';
import { roleOf } from './types.js';

/** Gerador pseudoaleatório com semente (mulberry32), para sorteios reproduzíveis em testes. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function newId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

export interface SkippedService { serviceId: number; reason: string }

/** Cria as vagas do fim de semana a partir dos serviços-modelo ATIVOS (com linha e ônibus ativos). */
export function buildSlotsFromServices(
  saturday: string,
  services: Service[],
  lines: Line[],
  buses: Bus[],
  makeId: () => string = newId,
): { entries: Entry[]; skipped: SkippedService[] } {
  if (!isSaturday(saturday)) throw new Error('A data escolhida não é um sábado.');
  const lm = new Map(lines.map((l) => [l.id, l]));
  const bm = new Map(buses.map((b) => [b.id, b]));
  const entries: Entry[] = [];
  const skipped: SkippedService[] = [];
  for (const s of services) {
    if (!s.active || (s.weekday !== 0 && s.weekday !== 6)) continue; // serviços de dias úteis ficam na escala semanal
    const l = lm.get(s.lineId);
    if (!l || !l.active) { skipped.push({ serviceId: s.id, reason: `linha ${l?.code ?? '?'} inativa ou inexistente` }); continue; }
    const b = s.busId == null ? null : bm.get(s.busId);
    if (s.busId != null && (!b || !b.active)) { skipped.push({ serviceId: s.id, reason: `carro ${b?.fleetNumber ?? '?'} inativo ou inexistente` }); continue; }
    entries.push({
      id: makeId(),
      date: s.weekday === 6 ? saturday : sundayOf(saturday),
      serviceId: s.id,
      lineId: l.id, lineCode: l.code, lineDescription: l.description,
      busId: b?.id ?? null, busFleet: b?.fleetNumber ?? '', busPlate: b?.plate ?? '',
      startTime: s.startTime, endTime: s.endTime, shiftName: s.shiftName,
      driverId: null, driverName: '', conductorId: null, conductorName: '',
    });
  }
  entries.sort(compareEntries);
  return { entries, skipped };
}

export function compareEntries(a: Entry, b: Entry): number {
  return a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime) || a.lineCode.localeCompare(b.lineCode, 'pt-BR', { numeric: true });
}

export interface GenerateInput {
  entries: Entry[];
  people: Person[];
  otherConfirmed: ConfirmedWork[];
  settings: Pick<Settings, 'maxServicesPerDay' | 'allowBothDays' | 'allowOutsideShift' | 'weekendAlternation'> & Partial<Pick<Settings, 'regime'>>;
  /** Mantém quem já está nas vagas (ex.: copiado da última escala) e só preenche as vazias. */
  keepAssigned?: boolean;
  /** Pessoa -> dias em que não pode trabalhar (ausência, sobra). */
  exclusions?: Map<number, Set<string>>;
  /** Pessoa -> dias em que dobra (sobra): pode fazer dois serviços e tem prioridade nas vagas do dia. */
  doubles?: Map<number, Set<string>>;
  /** Participações confirmadas no histórico por pessoa (prioriza quem tem menos). */
  historyCounts: Record<number, number>;
  /** Pessoa -> dias trabalhados de segunda a sexta (escala da semana), para o limite do regime (5x2/6x1). */
  weekWork?: Map<number, Set<string>>;
  seed?: number;
  /** Limite de nós da busca com retrocesso (proteção contra explosão combinatória). */
  nodeBudget?: number;
  /**
   * Tempo máximo da busca por função, em ms (padrão 1500). Passou disso, fica com a melhor escala achada até ali —
   * as vagas que sobrarem são cobertas depois pelo preenchimento final (outro turno, troca de folga, dobra).
   */
  timeBudgetMs?: number;
  /** Desliga a heurística de "vaga mais restrita primeiro" (usado em testes do retrocesso). */
  disableMrv?: boolean;
}

export interface Unfilled {
  entryId: string;
  role: AssignRole;
  description: string;
  reasons: string[];
}

export interface GenerateResult {
  entries: Entry[];
  unfilled: Unfilled[];
  exhaustive: boolean;
  nodes: number;
}

/**
 * Sorteio da escala.
 *
 * Para cada função (motorista / cobrador — conjuntos disjuntos de pessoas) executa uma busca em
 * profundidade com retrocesso:
 *  - escolhe primeiro a vaga com menos candidatos compatíveis (MRV);
 *  - tenta candidatos ordenados por (participações no histórico + vagas já recebidas neste sorteio),
 *    desempatando por uma ordem aleatória sorteada a cada geração;
 *  - se uma escolha levar a um beco sem saída, desfaz e tenta a próxima (retrocesso);
 *  - quando não existe solução completa, maximiza o número de vagas preenchidas, usando como limite
 *    superior um emparelhamento máximo (vaga × pessoa/dia) e poda por contagem otimista.
 * Nenhuma regra é relaxada: vagas sem candidato válido ficam vazias, com explicação.
 */
export function generateSchedule(input: GenerateInput): GenerateResult {
  const random = rng(input.seed ?? Math.floor(Math.random() * 2 ** 31));
  const confirmedIdx = indexConfirmed(input.otherConfirmed);
  const result = input.entries.map((e) => (input.keepAssigned ? { ...e } : { ...e, driverId: null, driverName: '', conductorId: null, conductorName: '' } as Entry));
  const unfilled: Unfilled[] = [];
  let exhaustive = true;
  let nodes = 0;

  for (const role of ['driver', 'conductor'] as AssignRole[]) {
    const pool = input.people.filter((p) => p.active && p.role === roleOf(role));
    const rank = new Map(pool.map((p) => [p.id, random()]));
    const r = solveRole(result, role, pool, rank, confirmedIdx, input);
    nodes += r.nodes;
    if (!r.exhaustive) exhaustive = false;
    r.assign.forEach((pid, i) => {
      if (pid == null) return;
      const p = pool.find((x) => x.id === pid);
      if (!p) return; // mantido de fora do grupo (ex.: cadastro mudou): fica como está
      if (role === 'driver') { result[i].driverId = p.id; result[i].driverName = p.name; }
      else { result[i].conductorId = p.id; result[i].conductorName = p.name; }
    });
  }

  // Sobrou vaga com "um dia por fim de semana": cobre com quem pode fazer sábado e domingo
  // (sem passar do limite de dias do regime nem cair em folga). Vaga coberta vale mais que a preferência.
  const open = () => result.some((e) => e.driverId == null || e.conductorId == null);
  if (!input.settings.allowBothDays && open()) {
    const both: GenerateInput = { ...input, keepAssigned: true, settings: { ...input.settings, allowBothDays: true } };
    for (const role of ['driver', 'conductor'] as AssignRole[]) {
      if (!result.some((e) => (role === 'driver' ? e.driverId : e.conductorId) == null)) continue;
      const pool = input.people.filter((p) => p.active && p.role === roleOf(role));
      const rank = new Map(pool.map((p) => [p.id, random()]));
      const r = solveRole(result, role, pool, rank, confirmedIdx, both);
      nodes += r.nodes;
      r.assign.forEach((pid, i) => {
        if (pid == null) return;
        const p = pool.find((x) => x.id === pid);
        if (!p) return;
        if (role === 'driver' && result[i].driverId == null) { result[i].driverId = p.id; result[i].driverName = p.name; }
        if (role === 'conductor' && result[i].conductorId == null) { result[i].conductorId = p.id; result[i].conductorName = p.name; }
      });
    }
  }

  for (const e of result) {
    for (const role of ['driver', 'conductor'] as AssignRole[]) {
      if ((role === 'driver' ? e.driverId : e.conductorId) != null) continue;
      unfilled.push({
        entryId: e.id, role,
        description: `${dayLabel(e.date)} ${fmtDate(e.date)} · ${e.startTime}–${e.endTime} · linha ${e.lineCode} · carro ${e.busFleet} · ${ROLE_TEXT[role]}`,
        reasons: explainUnfilled(e, role, input.people, result, confirmedIdx, input.settings),
      });
    }
  }
  return { entries: result, unfilled, exhaustive, nodes };
}

function solveRole(
  entries: Entry[], role: AssignRole, pool: Person[], rank: Map<number, number>,
  confirmedIdx: Map<number, Set<string>>, input: GenerateInput,
) {
  const n = entries.length;
  const budget = input.nodeBudget ?? 200_000;
  const deadline = Date.now() + (input.timeBudgetMs ?? 1500);
  const baseMax = input.settings.maxServicesPerDay;
  const dbl = (pi: number, date: string) => !!input.doubles?.get(pool[pi].id)?.has(date);
  const maxDay = input.doubles?.size ? Math.max(baseMax, 2) : baseMax; // limite superior (emparelhamento)
  const iv = entries.map((e) => (entryTimesValid(e) ? entryInterval(e) : null));
  const pre = entries.map((e) => (input.keepAssigned ? (role === 'driver' ? e.driverId : e.conductorId) : null));

  // Candidatos estáticos: função, ativo, disponibilidade e alternância semanal.
  const cands: number[][] = entries.map((e, i) => {
    if (!iv[i]) return [];
    const res: number[] = [];
    pool.forEach((p, pi) => {
      if (input.exclusions?.get(p.id)?.has(e.date)) return;
      // folga fixa do cadastro ou rodízio 5x2 — quem dobra (sobra) no dia não perde a dobra
      if (!input.doubles?.get(p.id)?.has(e.date) && regimeOff(p, e.date, input.settings.regime)) return;
      // regime: quem já completou os dias da semana (ex.: 5 no 5x2) não entra no fim de semana
      if ((input.weekWork?.get(p.id)?.size ?? 0) >= regimeDays(input.settings.regime)) return;
      if (!candidateProblem(e, role, p, { settings: input.settings, confirmedIdx, doubles: input.doubles }, [])) res.push(pi);
    });
    return res;
  });

  const personSlots: number[][] = pool.map(() => []);
  const outsideCache = new Map<string, number>();
  const outside = (pi: number, i: number) => {
    if (!input.settings.allowOutsideShift) return 0;
    const k = `${pi}|${i}`;
    if (!outsideCache.has(k)) outsideCache.set(k, iv[i] && isOutsideShift(entries[i], pool[pi]) ? 1 : 0);
    return outsideCache.get(k)!;
  };
  const load = pool.map((p) => input.historyCounts[p.id] ?? 0);

  const compatible = (pi: number, i: number): boolean => {
    // regime: dias da semana + dias do fim de semana não passam do limite (5 no 5x2, 6 no 6x1)
    const wk = input.weekWork?.get(pool[pi].id)?.size ?? 0;
    if (wk) {
      const days = new Set(personSlots[pi].map((j) => entries[j].date)); days.add(entries[i].date);
      if (wk + days.size > regimeDays(input.settings.regime)) return false;
    }
    let sameDay = 0;
    for (const j of personSlots[pi]) {
      if (entries[j].date === entries[i].date) sameDay++;
      else if (!input.settings.allowBothDays) return false; // um dia por fim de semana
      if (overlaps(iv[i]!, iv[j]!)) return false;
    }
    return sameDay < (dbl(pi, entries[i].date) ? Math.max(baseMax, 2) : baseMax);
  };

  // vagas já ocupadas (mantidas) entram como fixas
  const remaining = new Set<number>();
  const assign: (number | null)[] = new Array(n).fill(undefined);
  let prefilled = 0;
  for (let i = 0; i < n; i++) {
    if (pre[i] == null) { remaining.add(i); continue; }
    const pi = pool.findIndex((p) => p.id === pre[i]);
    prefilled++;
    assign[i] = pi >= 0 ? pi : null;
    if (pi >= 0) { personSlots[pi].push(i); load[pi]++; }
  }
  const open = [...remaining];
  const upper = prefilled + matchingUpperBound(open.map((i) => entries[i]), open.map((i) => cands[i]), maxDay);
  let best = -1;
  let bestAssign: (number | null)[] = new Array(n).fill(null);
  let nodes = 0;
  let stop = false;
  let aborted = false;

  const dfs = (filled: number) => {
    if (stop) return;
    if (++nodes > budget || ((nodes & 127) === 0 && Date.now() > deadline)) { stop = true; aborted = true; return; }
    if (remaining.size === 0) {
      if (filled > best) {
        best = filled;
        bestAssign = assign.map((x) => (x === undefined ? null : x));
        if (best >= upper) stop = true;
      }
      return;
    }
    // Contagem otimista + escolha da vaga mais restrita.
    let optimistic = filled;
    let pick = -1;
    let pickCount = Infinity;
    let pickOptions: number[] = [];
    for (const i of remaining) {
      const opts = cands[i].filter((pi) => compatible(pi, i));
      if (opts.length > 0) optimistic++;
      const key = input.disableMrv ? i : opts.length;
      if (key < pickCount || pick === -1) { pick = i; pickCount = key; pickOptions = opts; }
    }
    if (optimistic <= best) return;

    remaining.delete(pick);
    // Prioridade: quem está no próprio turno; depois quem tem menos participações; desempate aleatório.
    // Prioridade extra: quem tem sobra (dobra) no dia da vaga.
    const day = entries[pick].date;
    const sob = (pi: number) => (dbl(pi, day) ? 0 : 1);
    // Ordem: quem dobra (sobra) no dia, depois as pessoas normais e, por último, o folguista.
    const fol = (pi: number) => (pool[pi].folguista ? 1 : 0);
    // Depois, quem já trabalha na semana e ainda não completou os dias do regime (completa os 5 do 5x2).
    const wk = (pi: number) => input.weekWork?.get(pool[pi].id)?.size ?? 0;
    pickOptions.sort((a, b) => sob(a) - sob(b) || fol(a) - fol(b) || outside(a, pick) - outside(b, pick) || wk(b) - wk(a) || load[a] - load[b] || rank.get(pool[a].id)! - rank.get(pool[b].id)!);
    for (const pi of pickOptions) {
      assign[pick] = pi;
      personSlots[pi].push(pick);
      load[pi]++;
      dfs(filled + 1);
      load[pi]--;
      personSlots[pi].pop();
      if (stop) break;
    }
    if (!stop) {
      assign[pick] = null; // tentar deixar esta vaga vazia (só quando não há solução completa)
      dfs(filled);
    }
    assign[pick] = undefined as unknown as null;
    remaining.add(pick);
  };
  dfs(prefilled);

  return {
    assign: bestAssign.map((pi, i) => (pi == null ? (pre[i] ?? null) : pool[pi].id)),
    exhaustive: !aborted,
    nodes,
  };
}

/**
 * Limite superior de vagas preenchíveis: emparelhamento máximo bipartido entre vagas e
 * "pessoa no dia" (capacidade = limite diário), ignorando sobreposição de horário.
 */
function matchingUpperBound(entries: Entry[], cands: number[][], maxDay: number): number {
  const nodeOf = new Map<string, number>();
  const adj: number[][] = entries.map((e, i) =>
    cands[i].flatMap((pi) => {
      const out: number[] = [];
      for (let k = 0; k < Math.min(maxDay, entries.length); k++) {
        const key = `${pi}|${e.date}|${k}`;
        if (!nodeOf.has(key)) nodeOf.set(key, nodeOf.size);
        out.push(nodeOf.get(key)!);
      }
      return out;
    }),
  );
  const matchR = new Map<number, number>();
  const tryKuhn = (u: number, seen: Set<number>): boolean => {
    for (const v of adj[u]) {
      if (seen.has(v)) continue;
      seen.add(v);
      const cur = matchR.get(v);
      if (cur === undefined || tryKuhn(cur, seen)) { matchR.set(v, u); return true; }
    }
    return false;
  };
  let size = 0;
  for (let u = 0; u < entries.length; u++) if (tryKuhn(u, new Set())) size++;
  return size;
}

const REASON_TEXT: Record<ProblemCode, string> = {
  ROLE: 'função diferente',
  PERSON_INACTIVE: 'inativo(a)',
  AVAILABILITY: 'turno/horário incompatível com o serviço',
  WEEKLY_PREV: 'trabalhou no mesmo dia da semana anterior',
  WEEKLY_NEXT: 'já confirmado(a) no mesmo dia da semana seguinte',
  PERSON_OVERLAP: 'já escalado(a) em horário sobreposto nesta escala',
  DAY_LIMIT: 'já atingiu o limite de serviços no dia',
  SAME_WEEKEND: 'já escalado(a) no outro dia deste fim de semana',
};

/** Explica, em português, por que ninguém pôde ocupar a vaga. */
export function explainUnfilled(
  entry: Entry, role: AssignRole, people: Person[], all: Entry[],
  confirmedIdx: Map<number, Set<string>>, settings: Pick<Settings, 'maxServicesPerDay' | 'allowBothDays' | 'allowOutsideShift'>,
): string[] {
  const roleName = ROLE_TEXT[role];
  const plural = role === 'driver' ? 'motoristas' : 'cobradores';
  const n = (c: number) => `${c} ${c === 1 ? roleName : plural}`;
  if (!entryTimesValid(entry)) return ['Horário do serviço inválido.'];
  const ofRole = people.filter((p) => p.role === roleOf(role));
  const active = ofRole.filter((p) => p.active);
  if (ofRole.length === 0) return [`Nenhum ${roleName} cadastrado.`];
  if (active.length === 0) return [`Nenhum ${roleName} ativo (${ofRole.length} inativo(s)).`];
  const counts = new Map<ProblemCode, number>();
  let free = 0;
  for (const p of active) {
    const pr = candidateProblem(entry, role, p, { settings, confirmedIdx }, all);
    if (!pr) { free++; continue; }
    counts.set(pr.code, (counts.get(pr.code) ?? 0) + 1);
  }
  const out: string[] = [];
  const wd = weekdayOf(entry.date) === 6 ? 'sábado' : 'domingo';
  for (const [code, c] of counts) {
    let txt = REASON_TEXT[code];
    if (code === 'WEEKLY_PREV') txt = `trabalhou no ${wd} anterior (${fmtDate(addDays(entry.date, -7))})`;
    if (code === 'WEEKLY_NEXT') txt = `já confirmado(a) no ${wd} seguinte (${fmtDate(addDays(entry.date, 7))})`;
    if (code === 'DAY_LIMIT') txt = `já atingiu o limite de ${settings.maxServicesPerDay} serviço(s) no dia`;
    out.push(`${n(c)}: ${txt}.`);
  }
  if (free > 0) out.push(`${n(free)} livre(s), mas a busca foi interrompida antes de usá-los (tente gerar novamente).`);
  const usable = active.length - (counts.get('AVAILABILITY') ?? 0) - (counts.get('WEEKLY_PREV') ?? 0) - (counts.get('WEEKLY_NEXT') ?? 0);
  if (usable <= 0) out.unshift(`Nenhum ${roleName} ativo atende a esta vaga.`);
  else if (free === 0) out.unshift(`Falta de pessoas: ${usable === 1 ? `o único ${roleName} compatível já foi usado` : `os ${usable} ${plural} compatíveis já foram usados`} em outras vagas.`);
  return out;
}
