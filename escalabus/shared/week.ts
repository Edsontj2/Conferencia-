import { onVacation } from './occurrences.js';
/**
 * Escala semanal (segunda a sexta): regras e gerador.
 *
 * Regras (erro bloqueia confirmar; aviso só informa):
 *  - função errada, pessoa inativa, horários sobrepostos, mais serviços no dia do que o permitido → erro;
 *  - trabalhar na folga fixa → erro (aviso se a vaga foi fixada pelo usuário/assistente);
 *  - regime 6x1/5x2: dias trabalhados na semana (segunda a domingo, contando a escala de fim de semana) acima do limite → erro;
 *  - fora do turno da pessoa → aviso; jornada do dia acima da jornada de referência → aviso de hora extra;
 *  - vaga sem motorista/cobrador → pendência (impede confirmar);
 *  - ocorrências: escalado(a) no dia de ausência/sobra → erro; sobra sem a dobra → aviso;
 *  - 6x1: quem está na semana trabalha todos os dias úteis (salvo folga fixa ou ocorrência) → aviso se faltar dia.
 */
import { addDays, absInterval, dayLabel, fmtDate, fmtHours, fitsAvailability, isValidHM, overlaps, serviceMinutes, weekdayOf } from './time.js';
import { serviceRunsOn, type AssignRole, type Issue, type Line, type OccurrenceIndex, type Person, type Regime, type Service, type Settings, type WeekEntry, type WeekPin, type Bus } from './types.js';

export const WEEK_ROLE: Record<AssignRole, string> = { driver: 'motorista', conductor: 'cobrador' };
const roleNeeded = (r: AssignRole) => (r === 'driver' ? 'motorista' : 'cobrador');
const idOf = (e: WeekEntry, r: AssignRole) => (r === 'driver' ? e.driverId : e.conductorId);
const ROLES: AssignRole[] = ['driver', 'conductor'];

export const regimeDays = (r: Regime | undefined) => (r === '5x2' ? 5 : 6);

/** Segunda-feira da semana da data. */
export function mondayOf(date: string): string {
  const wd = weekdayOf(date);
  return addDays(date, wd === 0 ? -6 : 1 - wd);
}
/** Datas de segunda a sexta. */
export const weekDates = (monday: string) => [0, 1, 2, 3, 4].map((i) => addDays(monday, i));

/**
 * Folgas do rodízio 5x2 para quem não tem folga fixa no cadastro: 2 dias da semana (segunda a domingo)
 * sorteados por pessoa e semana — não precisam ser seguidos. O sorteio é estável (mesma pessoa e mesma semana
 * dão sempre os mesmos dias), para a escala da semana e a do fim de semana enxergarem as mesmas folgas.
 * Domingo sim, domingo não: numa semana a pessoa folga no domingo + 1 dia sorteado de segunda a sábado; na outra,
 * trabalha no domingo e as 2 folgas caem de segunda a sábado. Metade da equipe de cada função folga em cada domingo.
 */
/**
 * Semana em que a pessoa folga no domingo (5x2 sem folga fixa): alterna toda semana. A paridade usa id/2 para
 * dividir a equipe ao meio tanto quando motoristas e cobradores foram cadastrados intercalados quanto em sequência.
 */
export function sundayOffWeek(personId: number, monday: string): boolean {
  const week = Math.round((Date.parse(`${monday}T12:00:00Z`) - Date.parse('2026-01-05T12:00:00Z')) / (7 * 86_400_000));
  return (((week + Math.floor(personId / 2)) % 2) + 2) % 2 === 0;
}
/** Folga que não pode ser trocada de dia: a fixa do cadastro e o domingo do rodízio (domingo sim, domingo não). */
export const hardOff = (kind: OffKind | null, date: string) => kind === 'fixa' || (kind === 'rodizio' && weekdayOf(date) === 0);

/* Plano de folgas do rodízio por semana (calculado pela necessidade de cada dia; ver planRotation). */
const rotationPlans = new Map<string, Map<number, string[]>>();
/** Registra o plano de folgas da semana (servidor, a cada pedido; tela, com o plano que veio da API). */
export function setRotationPlan(monday: string, plan: Map<number, string[]>) {
  rotationPlans.delete(monday); rotationPlans.set(monday, plan);
  while (rotationPlans.size > 24) rotationPlans.delete(rotationPlans.keys().next().value!);
}
export const rotationPlanFor = (monday: string) => rotationPlans.get(monday);

const h32 = (txt: string) => { let h = 2166136261; for (const ch of txt) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return h; };
/**
 * Folgas do rodízio 5x2 pela necessidade: cada dia folga só quem sobra depois de cobrir os serviços do dia.
 * Domingo continua domingo sim, domingo não (metade da equipe); as outras folgas (de segunda a sábado) vão, uma a uma,
 * para o dia com mais gente sobrando naquela função — assim nenhum dia fica com folga demais e falta de gente.
 * Ordem das pessoas e desempates sorteados por semana (estável), para variar os dias entre as pessoas e as semanas.
 */
export function planRotation(monday: string, people: Person[], services: Service[]): Map<number, string[]> {
  const plan = new Map<number, string[]>();
  const days = [0, 1, 2, 3, 4, 5].map((i) => addDays(monday, i)); // segunda a sábado
  const sunday = addDays(monday, 6);
  for (const role of ['motorista', 'cobrador'] as const) {
    const team = people.filter((p) => p.active && p.role === role);
    const quinz = (p: Person) => !!p.quinzena && (!p.quinzenaUntil || monday <= p.quinzenaUntil);
    const rot = team.filter((p) => (p.daysOff ?? []).length < 2 && !quinz(p));
    // sobra por dia = quem pode trabalhar - serviços do dia
    const surplus = new Map(days.map((d) => {
      const wd = weekdayOf(d);
      const need = services.filter((x) => x.active && serviceRunsOn(x.weekday, wd)).length;
      const avail = team.filter((p) => !(p.daysOff ?? []).includes(wd) && !onVacation(p, d) && !(quinz(p) && wd === 6)).length;
      return [d, avail - need] as const;
    }));
    const picks = new Map<number, string[]>();
    const want = new Map<number, number>();
    for (const p of rot) {
      const fixed = p.daysOff ?? [];
      const sun = sundayOffWeek(p.id, monday) && !fixed.includes(0);
      picks.set(p.id, sun ? [sunday] : []);
      want.set(p.id, Math.max(0, 2 - fixed.length - (sun ? 1 : 0)));
    }
    const order = [...rot].sort((a, b) => h32(`${a.id}|${monday}`) - h32(`${b.id}|${monday}`));
    for (let pass = 0; pass < 2; pass++) {
      for (const p of order) {
        const mine = picks.get(p.id)!;
        if (pass >= want.get(p.id)!) continue;
        const fixed = p.daysOff ?? [];
        const opts = days.filter((d) => !fixed.includes(weekdayOf(d)) && !mine.includes(d) && !onVacation(p, d));
        if (!opts.length) continue;
        opts.sort((a, b) => surplus.get(b)! - surplus.get(a)! || h32(`${p.id}|${a}|${monday}`) - h32(`${p.id}|${b}|${monday}`));
        mine.push(opts[0]);
        surplus.set(opts[0], surplus.get(opts[0])! - 1);
      }
    }
    for (const [id, ds] of picks) plan.set(id, ds);
  }
  return plan;
}

export function rotationOffDays(personId: number, monday: string): string[] {
  const planned = rotationPlans.get(monday)?.get(personId);
  if (planned) return planned;
  let h = 2166136261;
  for (const ch of `${personId}|${monday}`) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  const next = () => { h = (Math.imul(h ^ (h >>> 15), 2246822507) + 0x9e3779b9) >>> 0; return h / 4294967296; };
  const week = Math.round((Date.parse(`${monday}T12:00:00Z`) - Date.parse('2026-01-05T12:00:00Z')) / (7 * 86_400_000));
  if (sundayOffWeek(personId, monday)) return [addDays(monday, Math.floor(next() * 6)), addDays(monday, 6)];
  const a = Math.floor(next() * 6);
  let b = Math.floor(next() * 5);
  if (b >= a) b++;
  return [a, b].sort().map((i) => addDays(monday, i));
}

export type OffKind = 'fixa' | 'rodizio';
/**
 * A pessoa folga nesta data pela regra do regime? Folga fixa do cadastro; no 5x2, sem folga fixa,
 * o rodízio de 2 dias sorteados. (Ausências, sobras e férias ficam em Faltas e sobras / no cadastro.)
 */
export function regimeOff(p: Pick<Person, 'id' | 'daysOff'> & Partial<Pick<Person, 'quinzena' | 'quinzenaUntil'>>, date: string, regime: Regime | undefined): OffKind | null {
  const fixed = p.daysOff ?? [];
  if (fixed.includes(weekdayOf(date))) return 'fixa';
  if (regime !== '5x2' || fixed.length >= 2) return null;
  const monday = mondayOf(date);
  // quinzena trabalha de segunda a sexta (manhã + tarde): as folgas do 5x2 são o fim de semana
  const quinz = !!p.quinzena && (!p.quinzenaUntil || monday <= p.quinzenaUntil);
  // 5x2 com menos de 2 folgas fixas (ex.: cadastro vindo do 6x1, com 1 folga): o rodízio completa até 2
  const rot = (quinz ? [addDays(monday, 5), addDays(monday, 6)] : rotationOffDays(p.id, monday)).filter((d) => !fixed.includes(weekdayOf(d)));
  return rot.slice(0, 2 - fixed.length).includes(date) ? 'rodizio' : null;
}

/** Quinzena vale nesta data? */
export function quinzenaOn(p: Person, date: string): boolean {
  return !!p.quinzena && (!p.quinzenaUntil || date <= p.quinzenaUntil);
}

export interface WeekContext {
  monday: string;
  people: Map<number, Person>;
  settings: Pick<Settings, 'maxServicesPerDay' | 'regime' | 'dailyHours'>;
  /** Dias trabalhados no sábado/domingo desta semana (escala de fim de semana confirmada ou em rascunho). */
  weekendWork: Map<number, Set<string>>;
  /** Ausências e sobras cadastradas na semana. */
  occ?: OccurrenceIndex;
}

/** Chave da escala anterior: mesmo dia da semana + mesmo serviço. */
export const prevKey = (date: string, serviceId: number) => `${weekdayOf(date)}|${serviceId}`;
export type PreviousMap = Map<string, { driverId: number | null; conductorId: number | null }>;

const label = (d: string) => `${dayLabel(d).toLowerCase()} ${fmtDate(d).slice(0, 5)}`;

export function validateWeek(entries: WeekEntry[], ctx: WeekContext): Issue[] {
  const issues: Issue[] = [];
  const dailyMin = (ctx.settings.dailyHours ?? 6) * 60;
  const limitDays = regimeDays(ctx.settings.regime);
  const perPerson = new Map<number, { e: WeekEntry; role: AssignRole }[]>();
  const scheduledDates = new Set(entries.map((e) => e.date));
  for (const e of entries) {
    for (const role of ROLES) {
      const pid = idOf(e, role);
      if (pid == null) {
        issues.push({ code: 'VACANCY', severity: 'incomplete', entryId: e.id, role, message: `Vaga sem ${WEEK_ROLE[role]}: ${label(e.date)} ${e.startTime} linha ${e.lineCode || '?'}.` });
        continue;
      }
      if (!perPerson.has(pid)) perPerson.set(pid, []);
      perPerson.get(pid)!.push({ e, role });
      const p = ctx.people.get(pid);
      const name = p?.name ?? (role === 'driver' ? e.driverName : e.conductorName);
      if (!p) { issues.push({ code: 'UNKNOWN', severity: 'warning', entryId: e.id, role, message: `${name} não está no cadastro de pessoas.` }); continue; }
      if (p.role !== roleNeeded(role)) issues.push({ code: 'ROLE', severity: 'error', entryId: e.id, role, message: `${p.name} é ${p.role} e está como ${WEEK_ROLE[role]} (${label(e.date)} ${e.startTime}).` });
      if (!p.active) issues.push({ code: 'INACTIVE', severity: 'error', entryId: e.id, role, message: `${p.name} está inativo(a).` });
      const off = regimeOff(p, e.date, ctx.settings.regime);
      if (off) {
        issues.push({ code: 'DAY_OFF', severity: e.pinned ? 'warning' : 'error', entryId: e.id, role,
          message: off === 'fixa' ? `${p.name} está na folga fixa (${label(e.date)}).`
            : hardOff(off, e.date) ? `${p.name} folga neste domingo (domingo sim, domingo não) e está escalado(a).`
            : `${p.name} está de folga (rodízio 5x2) em ${label(e.date)} e está escalado(a).` });
      }
      if (onVacation(p, e.date)) {
        issues.push({ code: 'ABSENT', severity: e.pinned ? 'warning' : 'error', entryId: e.id, role, message: `${p.name} está de férias em ${label(e.date)} (até ${fmtDate(p.feriasAte!)}) e está escalado(a).` });
      } else if (ctx.occ?.off.get(pid)?.has(e.date)) {
        const sobra = ctx.occ.double.has(pid) ? 'sobra/ausência' : 'ausência';
        issues.push({ code: 'ABSENT', severity: e.pinned ? 'warning' : 'error', entryId: e.id, role, message: `${p.name} tem ${sobra} registrada em ${label(e.date)} e está escalado(a).` });
      }
      if (isValidHM(e.startTime) && isValidHM(e.endTime) && !quinzenaOn(p, e.date) && !ctx.occ?.double.get(pid)?.has(e.date)
        && !fitsAvailability(e.date, e.startTime, e.endTime, p.availStart, p.availEnd)) {
        issues.push({ code: 'OUTSIDE_SHIFT', severity: 'warning', entryId: e.id, role, message: `${p.name} (${p.shiftName}) fora do turno: ${label(e.date)} ${e.startTime}–${e.endTime}${e.pinned ? ' — fixado a pedido' : ''}.` });
      }
    }
  }
  for (const [pid, list] of perPerson) {
    const p = ctx.people.get(pid);
    if (!p) continue;
    const byDate = new Map<string, { e: WeekEntry; role: AssignRole }[]>();
    for (const x of list) { if (!byDate.has(x.e.date)) byDate.set(x.e.date, []); byDate.get(x.e.date)!.push(x); }
    const dbl = ctx.occ?.double.get(pid);
    let extra = 0; let extraDays = 0; let total = 0;
    for (const [date, xs] of byDate) {
      const maxDay = Math.max(ctx.settings.maxServicesPerDay, quinzenaOn(p, date) || dbl?.has(date) ? 2 : 1);
      if (xs.length > maxDay) {
        for (const x of xs) issues.push({ code: 'DAY_LIMIT', severity: xs.length === 2 ? 'warning' : 'error', entryId: x.e.id, role: x.role,
          message: xs.length === 2 ? `${p.name} dobra em ${label(date)} (2 serviços) para cobrir vaga.` : `${p.name} tem ${xs.length} serviços em ${label(date)} (máximo 2).` });
      }
      for (let i = 0; i < xs.length; i++) {
        for (let j = i + 1; j < xs.length; j++) {
          const a = xs[i].e, b = xs[j].e;
          if (!isValidHM(a.startTime) || !isValidHM(a.endTime) || !isValidHM(b.startTime) || !isValidHM(b.endTime)) continue;
          if (overlaps(absInterval(a.date, a.startTime, a.endTime), absInterval(b.date, b.startTime, b.endTime))) {
            issues.push({ code: 'OVERLAP', severity: 'error', entryId: b.id, role: xs[j].role, message: `${p.name} em horários sobrepostos em ${label(date)}: ${a.startTime}–${a.endTime} e ${b.startTime}–${b.endTime}.` });
          }
        }
      }
      const min = xs.reduce((t, x) => t + serviceMinutes(x.e.startTime, x.e.endTime), 0);
      total += min;
      if (min > dailyMin) { extra += min - dailyMin; extraDays++; }
    }
    // hora extra: um aviso por pessoa na semana (acima de 1h no total, para não poluir)
    if (extra >= 60) {
      issues.push({ code: 'OVERTIME', severity: 'warning', entryId: list[0].e.id, role: list[0].role,
        message: `${p.name}: ${fmtHours(total)} na semana, ${fmtHours(extra)} de hora extra em ${extraDays} dia(s).` });
    }
    const days = new Set([...byDate.keys(), ...(ctx.weekendWork.get(pid) ?? [])]);
    if (days.size > limitDays) {
      issues.push({ code: 'REGIME', severity: 'error', entryId: list[0].e.id, role: list[0].role, message: `${p.name} trabalha ${days.size} dias nesta semana; o regime ${ctx.settings.regime ?? '6x1'} permite ${limitDays}.` });
    }
    // sobra: no dia da dobra a pessoa faz dois serviços
    for (const d of dbl ?? []) {
      if (!weekDates(ctx.monday).includes(d)) continue;
      if ((byDate.get(d)?.length ?? 0) < 2) {
        issues.push({ code: 'SOBRA', severity: 'warning', entryId: list[0].e.id, role: list[0].role, message: `${p.name} tem sobra: deve dobrar em ${label(d)} (está com ${byDate.get(d)?.length ?? 0} serviço).` });
      }
    }
    // 6x1: quem está na semana trabalha todos os dias úteis, salvo folga fixa ou ocorrência
    if ((ctx.settings.regime ?? '6x1') === '6x1' && days.size < limitDays) {
      const missing = weekDates(ctx.monday).filter((d) => scheduledDates.has(d) && !byDate.has(d)
        && !regimeOff(p, d, ctx.settings.regime) && !ctx.occ?.off.get(pid)?.has(d));
      if (missing.length) {
        issues.push({ code: 'MISSING_DAY', severity: 'warning', entryId: list[0].e.id, role: list[0].role,
          message: `${p.name} sem serviço em ${missing.map((d) => dayLabel(d).slice(0, 3).toLowerCase()).join(', ')} (6x1: trabalha todos os dias, salvo folga ou ocorrência).` });
      }
    }
  }
  return issues;
}

export const weekHasErrors = (issues: Issue[]) => issues.some((i) => i.severity === 'error');
export const weekCanConfirm = (issues: Issue[]) => !issues.some((i) => i.severity === 'error' || i.severity === 'incomplete');

/* ---------------- Montagem das vagas ---------------- */
let seqId = 0;
export const newWeekId = () => `w${Date.now().toString(36)}${(seqId++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Vagas da semana a partir dos serviços-modelo (dias úteis). */
export function weekSlots(monday: string, services: Service[], lines: Line[], buses: Bus[]): WeekEntry[] {
  const lm = new Map(lines.map((l) => [l.id, l]));
  const bm = new Map(buses.map((b) => [b.id, b]));
  const out: WeekEntry[] = [];
  for (const date of weekDates(monday)) {
    const wd = weekdayOf(date);
    const day = services.filter((s) => s.active && serviceRunsOn(s.weekday, wd))
      .sort((a, b) => a.startTime.localeCompare(b.startTime) || (a.code ?? '').localeCompare(b.code ?? '', 'pt-BR', { numeric: true }));
    for (const s of day) {
      const l = lm.get(s.lineId);
      if (!l || !l.active) continue;
      const b = s.busId == null ? undefined : bm.get(s.busId);
      out.push({
        id: newWeekId(), date, serviceId: s.id, seq: s.code ?? '', lineCode: l.code, busFleet: b?.active ? b.fleetNumber : '',
        startTime: s.startTime, endTime: s.endTime, shiftName: s.shiftName,
        driverId: null, driverName: '', conductorId: null, conductorName: '',
      });
    }
  }
  return out;
}

export function sortWeek(entries: WeekEntry[]): WeekEntry[] {
  return [...entries].sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime)
    || a.seq.localeCompare(b.seq, 'pt-BR', { numeric: true }) || a.lineCode.localeCompare(b.lineCode, 'pt-BR', { numeric: true }));
}

/* ---------------- Gerador ---------------- */
export interface WeekGenInput {
  monday: string;
  slots: WeekEntry[];
  people: Person[];
  settings: Pick<Settings, 'maxServicesPerDay' | 'regime' | 'dailyHours'>;
  weekendWork: Map<number, Set<string>>;
  /**
   * Última escala gerada (chave `prevKey`: dia da semana + serviço). Quem continua podendo
   * (mesma função, ativo, no turno, sem folga/ocorrência) fica exatamente onde estava.
   */
  previous?: PreviousMap;
  /** Sobras: pessoa -> dias em que dobra (pode fazer dois serviços). */
  doubles?: Map<number, Set<string>>;
  pins?: WeekPin[];
  /** Ausências pontuais (férias, atestado, pedido): pessoa -> datas em que não pode ser escalada. */
  exclusions?: Map<number, Set<string>>;
  /** Ajuste: mantém as atribuições já existentes nas vagas e só mexe no necessário. */
  keepAssigned?: boolean;
  seed?: number;
}
export interface WeekGenResult { entries: WeekEntry[]; unfilled: number; pinsApplied: number; pinProblems: string[]; kept: number; changed: number }

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 1_000_000) / 1_000_000; };
}

/**
 * Monta a semana:
 *  1. fixações pedidas (usuário/assistente) — valem mesmo fora do turno;
 *  2. quinzena — a pessoa faz manhã + tarde nos serviços preferenciais, segunda a sexta;
 *  3. repete a última escala — cada um no mesmo serviço do mesmo dia, se as regras dele não mudaram;
 *  4. titulares — serviço ainda vazio recebe a mesma pessoa a semana toda (folguistas ficam de fora);
 *  5. vagas restantes (folgas, ausências) — quem tem sobra no dia, depois as pessoas normais (menos horas)
 *     e, por último, os folguistas.
 */
export function generateWeek(input: WeekGenInput): WeekGenResult {
  const rand = rng(input.seed ?? Date.now());
  const people = input.people.filter((p) => p.active);
  const pm = new Map(input.people.map((p) => [p.id, p]));
  const limitDays = regimeDays(input.settings.regime);
  const entries: WeekEntry[] = input.slots.map((e) => (input.keepAssigned ? { ...e } : { ...e, driverId: null, driverName: '', conductorId: null, conductorName: '', pinned: false }));
  const excluded = (pid: number, date: string) => !!input.exclusions?.get(pid)?.has(date);
  const doubles = (pid: number, date: string) => !!input.doubles?.get(pid)?.has(date);
  const pinProblems: string[] = [];
  let pinsApplied = 0;

  // ocupação: pessoa -> data -> intervalos
  const busy = new Map<number, Map<string, { s: number; e: number; min: number }[]>>();
  const daysOf = (pid: number) => new Set([...(busy.get(pid)?.keys() ?? []), ...(input.weekendWork.get(pid) ?? [])]);
  const minutesOf = (pid: number) => [...(busy.get(pid)?.values() ?? [])].flat().reduce((t, x) => t + x.min, 0);
  const take = (pid: number, e: WeekEntry) => {
    if (!busy.has(pid)) busy.set(pid, new Map());
    const d = busy.get(pid)!;
    if (!d.has(e.date)) d.set(e.date, []);
    const iv = isValidHM(e.startTime) && isValidHM(e.endTime) ? absInterval(e.date, e.startTime, e.endTime) : { s: 0, e: 0 };
    d.get(e.date)!.push({ ...iv, min: serviceMinutes(e.startTime, e.endTime) });
  };
  const assign = (e: WeekEntry, role: AssignRole, p: Person) => {
    if (role === 'driver') { e.driverId = p.id; e.driverName = p.name; } else { e.conductorId = p.id; e.conductorName = p.name; }
    take(p.id, e);
  };
  const release = (e: WeekEntry, role: AssignRole) => {
    const pid = idOf(e, role);
    if (pid == null) return;
    if (role === 'driver') { e.driverId = null; e.driverName = ''; } else { e.conductorId = null; e.conductorName = ''; }
    // recalcula a ocupação da pessoa naquele dia
    const day = busy.get(pid)?.get(e.date);
    if (day) {
      const iv = isValidHM(e.startTime) && isValidHM(e.endTime) ? absInterval(e.date, e.startTime, e.endTime) : { s: 0, e: 0 };
      const k = day.findIndex((x) => x.s === iv.s && x.e === iv.e);
      if (k >= 0) day.splice(k, 1);
      if (!day.length) busy.get(pid)!.delete(e.date);
    }
  };
  // ajuste: registra quem já está escalado e tira quem ficou ausente
  if (input.keepAssigned) {
    for (const e of entries) for (const role of ROLES) {
      const pid = idOf(e, role);
      if (pid == null) continue;
      if (excluded(pid, e.date)) { if (role === 'driver') { e.driverId = null; e.driverName = ''; } else { e.conductorId = null; e.conductorName = ''; } continue; }
      take(pid, e);
    }
  }
  /** Pode assumir a vaga? `strict` exige o turno da pessoa. */
  const canTake = (p: Person, e: WeekEntry, role: AssignRole, strict: boolean, ignoreShift = false, dayMax?: number) => {
    if (p.role !== roleNeeded(role)) return false;
    if (regimeOff(p, e.date, input.settings.regime) || excluded(p.id, e.date)) return false;
    const today = busy.get(p.id)?.get(e.date) ?? [];
    // no automático: 1 serviço por dia (jornada normal); quinzena ou sobra = dois serviços
    if (today.length >= Math.max(dayMax ?? 1, quinzenaOn(p, e.date) || doubles(p.id, e.date) ? 2 : 1)) return false;
    if (!today.length && daysOf(p.id).size >= limitDays && !daysOf(p.id).has(e.date)) return false;
    if (isValidHM(e.startTime) && isValidHM(e.endTime)) {
      const iv = absInterval(e.date, e.startTime, e.endTime);
      if (today.some((x) => overlaps(x, iv))) return false;
      if (strict && !ignoreShift && !quinzenaOn(p, e.date) && !doubles(p.id, e.date) && !fitsAvailability(e.date, e.startTime, e.endTime, p.availStart, p.availEnd)) return false;
    }
    return true;
  };
  const free = (e: WeekEntry, role: AssignRole) => idOf(e, role) == null;

  // 1. fixações
  for (const pin of input.pins ?? []) {
    const p = pm.get(pin.personId);
    if (!p) { pinProblems.push(`Pessoa ${pin.personId} não encontrada.`); continue; }
    const role: AssignRole = pin.role ?? (p.role === 'motorista' ? 'driver' : 'conductor');
    for (const date of pin.dates) {
      // a pessoa sai de onde estava neste dia (o pedido manda)
      if (input.keepAssigned) for (const x of entries) if (x.date === date && idOf(x, role) === p.id && !x.pinned) release(x, role);
      const matches = (x: WeekEntry) => x.date === date && (
        (pin.serviceId != null && x.serviceId === pin.serviceId)
        || (pin.serviceId == null && (!pin.lineCode || sameLine(x.lineCode, pin.lineCode)) && (!pin.startTime || x.startTime === pin.startTime)));
      let e = entries.find((x) => matches(x) && free(x, role)) ?? (input.keepAssigned ? entries.find((x) => matches(x) && !x.pinned) : undefined);
      if (e && !free(e, role)) release(e, role); // substitui quem estava na vaga
      if (!e && pin.startTime) {
        // não há serviço com esse horário: cria a vaga pedida (ex.: "entra às 6h no .6")
        const end = pin.endTime || addMinutes(pin.startTime, (input.settings.dailyHours ?? 6) * 60);
        e = { id: newWeekId(), date, serviceId: null, seq: '', lineCode: pin.lineCode ?? '', busFleet: '', startTime: pin.startTime, endTime: end,
          shiftName: '', driverId: null, driverName: '', conductorId: null, conductorName: '', pinned: true, note: 'pedido do usuário' };
        entries.push(e);
      }
      if (!e) { pinProblems.push(`${p.name}: não há vaga livre ${pin.lineCode ? `na linha ${pin.lineCode}` : ''} em ${label(date)}.`); continue; }
      const today = busy.get(p.id)?.get(date) ?? [];
      if (isValidHM(e.startTime) && today.some((x) => overlaps(x, absInterval(e!.date, e!.startTime, e!.endTime)))) {
        pinProblems.push(`${p.name}: horário sobreposto em ${label(date)}.`); continue;
      }
      e.pinned = true;
      assign(e, role, p);
      pinsApplied++;
    }
  }

  // 2. quinzena (manhã + tarde nos serviços preferenciais)
  for (const p of people.filter((x) => x.quinzena)) {
    const role: AssignRole = p.role === 'motorista' ? 'driver' : 'conductor';
    for (const sid of [p.prefAmServiceId, p.prefPmServiceId]) {
      if (sid == null) continue;
      for (const e of entries.filter((x) => x.serviceId === sid && quinzenaOn(p, x.date))) {
        if (free(e, role) && canTake(p, e, role, false)) assign(e, role, p);
      }
    }
  }

  // 3. repete a última escala onde nada mudou
  let kept = 0; let changed = 0;
  if (input.previous?.size) {
    for (const e of sortWeek(entries)) {
      if (e.serviceId == null) continue;
      const prev = input.previous.get(prevKey(e.date, e.serviceId));
      if (!prev) continue;
      for (const role of ROLES) {
        const pid = role === 'driver' ? prev.driverId : prev.conductorId;
        if (pid == null || !free(e, role)) continue;
        const p = pm.get(pid);
        // folguista não tem serviço fixo: não repete a vaga que cobriu na semana anterior
        if (p?.folguista) continue;
        // quem já dobrava neste dia na escala anterior continua dobrando (até o limite configurado)
        if (p?.active && canTake(p, e, role, true, false, input.settings.maxServicesPerDay)) { assign(e, role, p); kept++; } else changed++;
      }
    }
  }

  // 3b. sobras: no dia da dobra a pessoa faz dois serviços. Pega uma vaga livre (no turno; se não houver, fora do turno);
  // se o dia já está todo ocupado (semana repetida ou ajuste), assume a vaga de quem trabalha mais dias na semana —
  // nunca uma vaga fixada a pedido. Quem sai fica livre para cobrir outras vagas.
  for (const [pid, ds] of input.doubles ?? []) {
    const p = pm.get(pid);
    if (!p?.active) continue;
    const role: AssignRole = p.role === 'motorista' ? 'driver' : 'conductor';
    for (const d of [...ds].sort()) {
      while ((busy.get(pid)?.get(d)?.length ?? 0) < 2) {
        const day = sortWeek(entries.filter((e) => e.date === d));
        let e = day.find((x) => free(x, role) && canTake(p, x, role, true)) ?? day.find((x) => free(x, role) && canTake(p, x, role, false));
        if (!e) {
          const taken = (strict: boolean) => day
            .filter((x) => !free(x, role) && !x.pinned && idOf(x, role) !== pid && canTake(p, x, role, strict))
            .sort((x, y) => Number(!!pm.get(idOf(y, role)!)?.folguista) - Number(!!pm.get(idOf(x, role)!)?.folguista)
              || daysOf(idOf(y, role)!).size - daysOf(idOf(x, role)!).size || minutesOf(idOf(y, role)!) - minutesOf(idOf(x, role)!));
          e = taken(true)[0] ?? taken(false)[0];
          if (e) release(e, role);
        }
        if (!e) break;
        assign(e, role, p);
      }
    }
  }

  // 4. titulares por serviço (mesma pessoa de segunda a sexta)
  const byService = new Map<number, WeekEntry[]>();
  for (const e of entries) if (e.serviceId != null) { if (!byService.has(e.serviceId)) byService.set(e.serviceId, []); byService.get(e.serviceId)!.push(e); }
  // serviços com menos candidatos primeiro (mais difíceis)
  const svcOrder = [...byService.entries()].map(([sid, es]) => ({ sid, es, n: es.length, k: rand() })).sort((a, b) => b.n - a.n || a.k - b.k);
  for (const role of ROLES) {
    for (const { sid, es } of svcOrder) {
      const open = es.filter((e) => free(e, role));
      if (!open.length) continue;
      // quem já fazia este serviço nos outros dias da semana continua nele
      const holders = new Set(es.map((e) => idOf(e, role)).filter((x): x is number => x != null));
      const score = (p: Person) => {
        const ok = open.filter((e) => canTake(p, e, role, true)).length;
        if (!ok) return -1;
        return ok * 100 + (holders.has(p.id) ? 1000 : 0) - minutesOf(p.id) / 60 + rand();
      };
      let best: Person | null = null; let bestScore = 0;
      for (const p of people) {
        if (p.folguista) continue; // folguista não vira titular de serviço
        const sc = score(p);
        if (sc > bestScore) { best = p; bestScore = sc; }
      }
      if (!best) continue;
      for (const e of open) if (free(e, role) && canTake(best, e, role, true)) assign(e, role, best);
    }
  }

  // 5. vagas restantes — primeiro quem tem sobra (dobra) no dia, depois as pessoas normais (quem tem menos horas)
  //    e, por último, os folguistas
  let unfilled = 0;
  for (const e of sortWeek(entries)) {
    for (const role of ROLES) {
      if (!free(e, role)) continue;
      const pick = (strict: boolean) => people.filter((p) => canTake(p, e, role, strict))
        .map((p) => ({ p, k: (doubles(p.id, e.date) ? -1e6 : 0) + (p.folguista ? 1e6 : 0) + minutesOf(p.id) + rand() * 30 })).sort((a, b) => a.k - b.k)[0]?.p;
      const p = pick(true) ?? pick(false);
      if (p) assign(e, role, p); else unfilled++;
    }
  }
  return { entries: sortWeek(entries), unfilled, pinsApplied, pinProblems, kept, changed };
}

/** Compara códigos de linha tolerando ".6" × "0.6" × "141.6" (o final da linha). */
export function sameLine(a: string, b: string): boolean {
  const x = a.trim().toLowerCase(); const y = b.trim().toLowerCase();
  if (!x || !y) return false;
  if (x === y) return true;
  const strip = (v: string) => v.replace(/^0+(?=\.)/, '');
  if (strip(x) === strip(y)) return true;
  return y.startsWith('.') ? x.endsWith(y) : x.startsWith('.') ? y.endsWith(x) : false;
}

export function addMinutes(hm: string, min: number): string {
  const [h, m] = hm.split(':').map(Number);
  const t = (((h * 60 + m + min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

/* ---------------- Horas ---------------- */
export interface PersonHours { personId: number; name: string; role: string; days: number; minutes: number; overtime: number; services: number }

/** Horas por pessoa (semana + fim de semana), com hora extra acima da jornada diária. */
export function hoursByPerson(items: { date: string; startTime: string; endTime: string; driverId: number | null; driverName: string; conductorId: number | null; conductorName: string }[], dailyHours: number): PersonHours[] {
  const m = new Map<number, { name: string; role: string; byDay: Map<string, number>; services: number }>();
  for (const e of items) {
    const min = serviceMinutes(e.startTime, e.endTime);
    for (const [id, name, role] of [[e.driverId, e.driverName, 'motorista'], [e.conductorId, e.conductorName, 'cobrador']] as const) {
      if (id == null) continue;
      if (!m.has(id)) m.set(id, { name, role, byDay: new Map(), services: 0 });
      const x = m.get(id)!;
      x.byDay.set(e.date, (x.byDay.get(e.date) ?? 0) + min);
      x.services++;
    }
  }
  const lim = dailyHours * 60;
  return [...m.entries()].map(([personId, x]) => {
    const vals = [...x.byDay.values()];
    return {
      personId, name: x.name, role: x.role, days: x.byDay.size, services: x.services,
      minutes: vals.reduce((t, v) => t + v, 0), overtime: vals.reduce((t, v) => t + Math.max(0, v - lim), 0),
    };
  }).sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name));
}

/* ---------------- Vagas que sobraram: preenchimento final (semana + fim de semana) ---------------- */
type Slot = { date: string; startTime: string; endTime: string; driverId: number | null; driverName: string; conductorId: number | null; conductorName: string; pinned?: boolean };

/**
 * A escala tem que sair completa. Depois do gerador, cada vaga ainda vazia é coberta, nesta ordem:
 *  1. alguém livre no dia (no turno; se não houver, de outro turno — quem é da tarde cobre a manhã e vice-versa)
 *     que ainda tem dia livre no regime; ou uma troca: quem pode cobrir mas está no limite de dias passa outro dia
 *     dele para alguém com dia livre e assume a vaga;
 *  2. dobra: quem já trabalha no dia faz um segundo serviço sem sobrepor horário (manhã + tarde).
 * Ninguém passa do limite de dias do regime, ninguém trabalha em folga fixa, folga de domingo, férias ou falta,
 * folguista fica por último e vaga fixada a pedido não é tocada. Altera as listas recebidas; devolve quantas cobriu.
 */
export function fillVacancies(input: {
  week: Slot[]; weekend: Slot[]; people: Person[]; regime: Regime | undefined; allowOutsideShift: boolean;
  /** Pode receber pessoa / ceder um dia na troca? (ex.: escala confirmada, dias fora do ajuste) Padrão: tudo. */
  editable?: (e: Slot) => boolean;
  /** Folga no dia (fixa, rodízio 5x2, férias, ausência, alternância): quem está de folga nunca entra. */
  offKind: (p: Person, date: string) => 'dura' | 'rodizio' | null;
  /** Quem tem sobra (dobra registrada) no dia: entra primeiro. */
  doubles?: Map<number, Set<string>>;
}): number {
  const limit = regimeDays(input.regime);
  const editable = input.editable ?? (() => true);
  const all = [...input.week, ...input.weekend];
  const has = (e: Slot, pid: number) => e.driverId === pid || e.conductorId === pid;
  const dayOf = (pid: number, d: string) => all.filter((e) => e.date === d && has(e, pid));
  const daysOf = (pid: number) => new Set(all.filter((e) => has(e, pid)).map((e) => e.date)).size;
  const minutesOf = (pid: number) => all.filter((e) => has(e, pid)).reduce((t, e) => t + serviceMinutes(e.startTime, e.endTime), 0);
  const inShift = (p: Person, e: Slot) => !isValidHM(e.startTime) || !isValidHM(e.endTime) || fitsAvailability(e.date, e.startTime, e.endTime, p.availStart, p.availEnd);
  const clash = (pid: number, e: Slot) => {
    if (!isValidHM(e.startTime) || !isValidHM(e.endTime)) return true;
    const iv = absInterval(e.date, e.startTime, e.endTime);
    return dayOf(pid, e.date).some((x) => !isValidHM(x.startTime) || !isValidHM(x.endTime) || overlaps(absInterval(x.date, x.startTime, x.endTime), iv));
  };
  let dobra = false;
  const offOk = (p: Person, d: string) => !input.offKind(p, d);
  const can = (p: Person, e: Slot, role: AssignRole) => {
    if (!p.active || p.role !== roleNeeded(role) || !offOk(p, e.date)) return false;
    const today = dayOf(p.id, e.date);
    if (!today.length) return true;
    return dobra && today.length < 2 && !clash(p.id, e);
  };
  // ordem: quem tem sobra no dia, no turno, não folguista, menos dias, menos horas
  const rank = (e: Slot) => (a: Person, b: Person) =>
    Number(!!input.doubles?.get(b.id)?.has(e.date)) - Number(!!input.doubles?.get(a.id)?.has(e.date))
    || Number(!inShift(a, e)) - Number(!inShift(b, e)) || Number(!!a.folguista) - Number(!!b.folguista)
    || daysOf(a.id) - daysOf(b.id) || minutesOf(a.id) - minutesOf(b.id) || a.id - b.id;
  const put = (e: Slot, role: AssignRole, p: Person) => { if (role === 'driver') { e.driverId = p.id; e.driverName = p.name; } else { e.conductorId = p.id; e.conductorName = p.name; } };
  const roomFor = (p: Person, d: string) => daysOf(p.id) < limit || dayOf(p.id, d).length > 0;
  let fixed = 0;
  // a folga (inclusive a do rodízio 5x2) nunca é usada: quem está de folga no dia não entra
  for (const dd of [false, true]) {
    dobra = dd;
    for (const ew of all) {
      if (!editable(ew)) continue;
      for (const role of ROLES) {
        if (idOf(ew as WeekEntry, role) != null) continue;
        const cands = input.people.filter((p) => can(p, ew, role) && (input.allowOutsideShift || dobra || inShift(p, ew))).sort(rank(ew));
        const direct = cands.find((p) => roomFor(p, ew.date));
        if (direct) { put(ew, role, direct); fixed++; continue; }
        // troca: P (sem dia livre) passa outro dia dele para Q (com dia livre ou, na rodada da dobra, que já trabalha
        // naquele dia — ex.: um faz os 2 serviços do sábado e o outro fica livre para o domingo) e assume a vaga
        let done = false;
        for (const p of cands) {
          for (const x of all.filter((e) => e.date !== ew.date && idOf(e as WeekEntry, role) === p.id && !e.pinned && editable(e) && dayOf(p.id, e.date).length === 1)) {
            const q = input.people.filter((o) => o.id !== p.id && can(o, x, role) && roomFor(o, x.date)).sort(rank(x))[0];
            if (!q) continue;
            put(x, role, q); put(ew, role, p); fixed++; done = true; break;
          }
          if (done) break;
        }
      }
    }
  }
  return fixed;
}
/** Compatível com o nome antigo (semana completa). */
export const rebalanceFullWeek = (input: Parameters<typeof fillVacancies>[0] & { fillWeekend?: boolean }) => {
  const wk = new Set(input.week);
  return fillVacancies({ ...input, editable: input.fillWeekend === false ? (e) => wk.has(e) : input.editable });
};

