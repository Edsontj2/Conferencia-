import type { Q } from './db.js';
import { nowIso } from './db.js';
import * as repo from './repo.js';
import { buildContextMaps, candidateProblem, canConfirm, hasErrors, indexConfirmed, isOutsideShift, validateSchedule, weeklyConflict, type RuleContext } from '../shared/rules.js';
import { listOccurrences, occurrenceIndex, offList } from './occurrences.js';
import { buildSlotsFromServices, compareEntries, generateSchedule } from '../shared/generator.js';
import { fillVacancies, hardOff, regimeDays, regimeOff } from '../shared/week.js';
import { onVacation } from '../shared/occurrences.js';
import { diffEntries } from '../shared/diff.js';
import { ensureRotation } from './rotation.js';
import { absInterval, addDays, isSaturday, isValidHM, overlaps, sundayOf, weekdayOf } from '../shared/time.js';
import type { AssignRole, Entry, Issue, OccurrenceIndex, Person, Schedule, Settings } from '../shared/types.js';

/**
 * Folgas para o preenchimento final das vagas: 'dura' (falta, férias, folga fixa, domingo do rodízio e, com
 * `confirmed`, a alternância de sábado/domingo) ou 'rodizio' (folga sorteada do 5x2, pode mudar de dia).
 */
export function vacancyOffKind(settings: Pick<Settings, 'regime' | 'weekendAlternation'>, occ: OccurrenceIndex | undefined, confirmed?: Map<number, Set<string>>) {
  return (p: Person, d: string): 'dura' | 'rodizio' | null => {
    if (occ?.off.get(p.id)?.has(d) || onVacation(p, d)) return 'dura';
    if (occ?.double.get(p.id)?.has(d)) return null;
    const wd = weekdayOf(d);
    if (confirmed && settings.weekendAlternation !== false && (wd === 6 || wd === 0) && weeklyConflict(p.id, d, confirmed)) return 'dura';
    const r = regimeOff(p, d, settings.regime);
    return hardOff(r, d) ? 'dura' : r ? 'rodizio' : null;
  };
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) { super(message); }
}

/** Serializa todas as gravações de escalas (evita duas confirmações simultâneas de fins de semana vizinhos). */
const lockSchedules = (q: Q) => q('SELECT pg_advisory_xact_lock(7300452)');

/** Contexto de regras de um fim de semana: cadastros + escalas confirmadas vizinhas (±7 dias). */
export async function weekendContext(q: Q, saturday: string, scheduleId: number | null, baseline?: Entry[]): Promise<RuleContext> {
  if (!isSaturday(saturday)) throw new HttpError(400, 'A data base da escala precisa ser um sábado.');
  await ensureRotation(q, addDays(saturday, -5));
  const sun = sundayOf(saturday);
  // Consultas em sequência: a transação usa uma única conexão.
  const people = await repo.listPeople(q);
  const lines = await repo.listLines(q);
  const buses = await repo.listBuses(q);
  const otherConfirmed = await repo.confirmedWorkBetween(q, addDays(saturday, -7), addDays(sun, 7), scheduleId);
  const settings = await repo.getSettings(q);
  const hasSat = await repo.hasConfirmedOn(q, addDays(saturday, -7), scheduleId);
  const hasSun = await repo.hasConfirmedOn(q, addDays(sun, -7), scheduleId);
  const occ = await occurrenceIndex(q, saturday, sun);
  return {
    saturday, ...buildContextMaps(people, lines, buses), otherConfirmed, settings, baseline, occ,
    historyMissing: { saturday: !hasSat, sunday: !hasSun }, weekWork: await weekWorkFor(q, saturday),
  };
}

/** Dias trabalhados de segunda a sexta (escala da semana não cancelada) da semana deste sábado, por pessoa. */
export async function weekWorkFor(q: Q, saturday: string): Promise<Map<number, Set<string>>> {
  const rows = await q<{ date: string; driver_id: number | null; conductor_id: number | null }>(
    `SELECT e.date, e.driver_id, e.conductor_id FROM week_entries e JOIN week_schedules s ON s.id = e.schedule_id
     WHERE s.status <> 'cancelada' AND e.date BETWEEN ? AND ?`, [addDays(saturday, -5), addDays(saturday, -1)]);
  const m = new Map<number, Set<string>>();
  for (const r of rows) for (const id of [r.driver_id, r.conductor_id]) {
    if (id == null) continue;
    if (!m.has(Number(id))) m.set(Number(id), new Set());
    m.get(Number(id))!.add(String(r.date));
  }
  return m;
}

/**
 * Preenche os campos de snapshot (nomes, código da linha, carro, placa) a partir dos cadastros.
 * Se a atribuição não mudou em relação à versão salva, mantém o snapshot antigo (preserva o histórico).
 */
export function normalizeEntries(entries: Entry[], ctx: RuleContext): Entry[] {
  const base = new Map((ctx.baseline ?? []).map((e) => [e.id, e]));
  return entries.map((e) => {
    const b = base.get(e.id);
    const out: Entry = { ...e };
    if (e.lineId == null) { out.lineCode = ''; out.lineDescription = null; }
    else if (b && b.lineId === e.lineId) { out.lineCode = b.lineCode; out.lineDescription = b.lineDescription; }
    else { const l = ctx.lines.get(e.lineId); out.lineCode = l?.code ?? ''; out.lineDescription = l?.description ?? null; }
    if (e.busId == null) { out.busFleet = ''; out.busPlate = ''; }
    else if (b && b.busId === e.busId) { out.busFleet = b.busFleet; out.busPlate = b.busPlate; }
    else { const x = ctx.buses.get(e.busId); out.busFleet = x?.fleetNumber ?? ''; out.busPlate = x?.plate ?? ''; }
    if (e.driverId == null) out.driverName = '';
    else if (b && b.driverId === e.driverId) out.driverName = b.driverName;
    else out.driverName = ctx.people.get(e.driverId)?.name ?? '';
    if (e.conductorId == null) out.conductorName = '';
    else if (b && b.conductorId === e.conductorId) out.conductorName = b.conductorName;
    else out.conductorName = ctx.people.get(e.conductorId)?.name ?? '';
    out.shiftName = (e.shiftName ?? '').trim();
    return out;
  }).sort(compareEntries);
}

function assertSavable(issues: Issue[]) {
  if (hasErrors(issues)) throw new HttpError(422, 'A escala viola regras obrigatórias e não foi salva.', { issues });
}

export async function getWeekend(q: Q, saturday: string) {
  const schedule = await repo.openScheduleForWeekend(q, saturday);
  const ctx = await weekendContext(q, saturday, schedule?.id ?? null, schedule?.entries);
  const issues = schedule ? validateSchedule(schedule.entries, ctx) : validateSchedule([], ctx).filter((i) => i.severity === 'warning');
  const cancelled = (await repo.listSchedulesMeta(q, { from: saturday, to: saturday, status: 'cancelada' })).filter((s) => s.saturday === saturday);
  return {
    saturday, sunday: sundayOf(saturday), schedule, issues, cancelled, off: await offList(q, saturday, sundayOf(saturday)),
    context: {
      otherConfirmed: ctx.otherConfirmed, historyMissing: ctx.historyMissing, historyCounts: await repo.historyCounts(q), occurrences: await listOccurrences(q, saturday, sundayOf(saturday)),
      weekWork: Object.fromEntries([...(ctx.weekWork ?? new Map())].map(([k, v]) => [k, [...v]])),
      rotation: await ensureRotation(q, addDays(saturday, -5)),
    },
  };
}

/**
 * Base para repetir: para cada dia (sábado e domingo), a escala mais recente antes deste fim de semana
 * que tenha serviços naquele dia (qualquer status, exceto cancelada).
 * Com a alternância (sábado sim, sábado não), a base é a de duas semanas antes (mesmo "turno" de fim de semana).
 */
async function previousWeekend(q: Q, saturday: string, alternation: boolean): Promise<{ entries: Entry[]; basedOn: string | null }> {
  const all = await q<{ id: number; saturday: string }>("SELECT id, saturday FROM schedules WHERE saturday < ? AND status <> 'cancelada' ORDER BY saturday DESC, id DESC LIMIT 12", [saturday]);
  const weeks = (d: string) => Math.round((Date.parse(`${saturday}T12:00:00Z`) - Date.parse(`${d}T12:00:00Z`)) / (7 * 86_400_000));
  const rows = alternation ? all.filter((r) => weeks(String(r.saturday)) % 2 === 0) : all;
  const entries: Entry[] = [];
  const done = new Set<number>();
  let basedOn: string | null = null;
  for (const r of rows) {
    const s = await repo.loadSchedule(q, Number(r.id));
    for (const wd of [6, 0]) {
      if (done.has(wd)) continue;
      const day = (s?.entries ?? []).filter((e) => weekdayOf(e.date) === wd && e.serviceId != null);
      if (!day.length) continue;
      entries.push(...day); done.add(wd); basedOn ??= String(r.saturday);
    }
    if (done.size === 2) break;
  }
  return { entries, basedOn };
}

/**
 * Copia a última escala: cada pessoa volta para o mesmo serviço do mesmo dia (sábado/domingo),
 * desde que as regras dela não tenham mudado (ativa, mesma função, no turno, sem ausência/sobra, sem conflito).
 */
export function copyPrevious(slots: Entry[], prev: Entry[], ctx: RuleContext): { kept: number; changed: number } {
  const map = new Map<string, Entry>();
  for (const e of prev) if (e.serviceId != null) { const k = `${weekdayOf(e.date)}|${e.serviceId}`; if (!map.has(k)) map.set(k, e); }
  const confirmedIdx = indexConfirmed(ctx.otherConfirmed);
  let kept = 0; let changed = 0;
  for (const e of slots) {
    const pe = e.serviceId == null ? undefined : map.get(`${weekdayOf(e.date)}|${e.serviceId}`);
    if (!pe) continue;
    for (const role of ['driver', 'conductor'] as AssignRole[]) {
      const pid = role === 'driver' ? pe.driverId : pe.conductorId;
      if (pid == null) continue;
      const p = ctx.people.get(pid);
      // folguista não tem serviço fixo: a vaga volta a ser vaga e o gerador decide
      if (p?.folguista) continue;
      // regime: quem já completou os dias na escala da semana não repete no fim de semana
      if ((ctx.weekWork?.get(pid)?.size ?? 0) + slots.filter((x) => x.date !== e.date && (x.driverId === pid || x.conductorId === pid)).length >= regimeDays(ctx.settings.regime)) { changed++; continue; }
      const ok = !!p && !ctx.occ?.off.get(pid)?.has(e.date) && !isOutsideShift(e, p) && !regimeOff(p, e.date, ctx.settings.regime)
        && !candidateProblem(e, role, p, { settings: ctx.settings, confirmedIdx, doubles: ctx.occ?.double }, slots);
      if (!ok) { changed++; continue; }
      if (role === 'driver') { e.driverId = p.id; e.driverName = p.name; } else { e.conductorId = p.id; e.conductorName = p.name; }
      kept++;
    }
  }
  applyDoubles(slots, ctx);
  return { kept, changed };
}

/**
 * Sobras: no dia da dobra a pessoa faz dois serviços. Usa vaga livre se houver; se a repetição já ocupou o dia,
 * assume a vaga de quem tem mais serviços no fim de semana (no turno dela; se não houver, fora do turno).
 * Quem sai vira vaga aberta, que o gerador preenche depois.
 */
export function applyDoubles(slots: Entry[], ctx: RuleContext) {
  for (const [pid, ds] of ctx.occ?.double ?? []) {
    const p = ctx.people.get(pid);
    if (!p?.active) continue;
    const role: AssignRole = p.role === 'motorista' ? 'driver' : 'conductor';
    const idOf = (e: Entry) => (role === 'driver' ? e.driverId : e.conductorId);
    const iv = (e: Entry) => absInterval(e.date, e.startTime, e.endTime);
    const load = (id: number | null) => (id == null ? -1 : slots.filter((x) => x.driverId === id || x.conductorId === id).length);
    for (const d of [...ds].sort()) {
      if (ctx.occ?.off.get(pid)?.has(d)) continue;
      for (let n = 0; n < 4; n++) {
        const mine = slots.filter((e) => e.date === d && idOf(e) === pid);
        if (mine.length >= 2) break;
        const fits = (e: Entry) => e.date === d && idOf(e) !== pid && isValidHM(e.startTime) && isValidHM(e.endTime) && !mine.some((m) => overlaps(iv(m), iv(e)));
        const pick = (inShift: boolean) => slots.filter((e) => fits(e) && (!inShift || !isOutsideShift(e, p)))
          .sort((a, b) => Number(idOf(a) != null) - Number(idOf(b) != null)
            || Number(!!(idOf(b) != null && ctx.people.get(idOf(b)!)?.folguista)) - Number(!!(idOf(a) != null && ctx.people.get(idOf(a)!)?.folguista))
            || load(idOf(b)) - load(idOf(a)))[0];
        const e = pick(true) ?? pick(false);
        if (!e) break;
        if (role === 'driver') { e.driverId = p.id; e.driverName = p.name; } else { e.conductorId = p.id; e.conductorName = p.name; }
      }
    }
  }
}

/** Sorteio: retorna uma PROPOSTA (não salva). Parte da última escala e só muda o que as regras exigem. */
export async function generate(q: Q, saturday: string, seed?: number) {
  const existing = await repo.openScheduleForWeekend(q, saturday);
  const ctx = await weekendContext(q, saturday, existing?.id ?? null);
  const slots = buildSlotsFromServices(saturday, await repo.listServices(q), [...ctx.lines.values()], [...ctx.buses.values()]);
  const prev = await previousWeekend(q, saturday, ctx.settings.weekendAlternation !== false);
  const copy = copyPrevious(slots.entries, prev.entries, ctx);
  const r = generateSchedule({
    entries: slots.entries, people: [...ctx.people.values()], otherConfirmed: ctx.otherConfirmed,
    settings: ctx.settings, historyCounts: await repo.historyCounts(q), seed,
    keepAssigned: true, exclusions: ctx.occ?.off, doubles: ctx.occ?.double, weekWork: ctx.weekWork,
  });
  // vaga que sobrou: preenche com outro turno, folga do rodízio trocada ou dobra (a semana não é mexida)
  let unfilled = r.unfilled;
  if (unfilled.length) {
    const weekSlotsOf = [...(ctx.weekWork ?? new Map<number, Set<string>>())].flatMap(([pid, ds]) => [...ds].map((date) => ({
      date, startTime: '', endTime: '', driverId: pid, driverName: '', conductorId: null, conductorName: '' })));
    const n = fillVacancies({
      week: weekSlotsOf, weekend: r.entries, people: [...ctx.people.values()], regime: ctx.settings.regime, allowOutsideShift: ctx.settings.allowOutsideShift !== false,
      editable: (e) => r.entries.includes(e as Entry), offKind: vacancyOffKind(ctx.settings, ctx.occ, indexConfirmed(ctx.otherConfirmed)), doubles: ctx.occ?.double,
    });
    if (n) unfilled = unfilled.filter((u) => { const e = r.entries.find((x) => x.id === u.entryId); return !e || (u.role === 'driver' ? e.driverId : e.conductorId) == null; });
  }
  const entries = normalizeEntries(r.entries, ctx);
  return {
    entries, unfilled, skipped: slots.skipped, exhaustive: r.exhaustive,
    issues: validateSchedule(entries, ctx),
    existing: existing ? { id: existing.id, status: existing.status, version: existing.version } : null,
    basedOn: prev.basedOn, kept: copy.kept, changed: copy.changed,
  };
}

export async function validateDraft(q: Q, saturday: string, entries: Entry[], scheduleId: number | null) {
  const base = scheduleId ? (await repo.loadSchedule(q, scheduleId))?.entries : undefined;
  const ctx = await weekendContext(q, saturday, scheduleId, base);
  const norm = normalizeEntries(entries, ctx);
  return { entries: norm, issues: validateSchedule(norm, ctx) };
}

export async function createSchedule(q: Q, username: string, input: { saturday: string; entries: Entry[]; notes?: string | null }): Promise<Schedule> {
  await lockSchedules(q);
  if (await repo.openScheduleForWeekend(q, input.saturday)) {
    throw new HttpError(409, 'Já existe uma escala (rascunho ou confirmada) para este fim de semana. Abra-a para editar ou cancele-a antes.');
  }
  const ctx = await weekendContext(q, input.saturday, null);
  const entries = normalizeEntries(input.entries, ctx);
  assertSavable(validateSchedule(entries, ctx));
  const now = nowIso();
  const [{ id }] = await q<{ id: number }>(`INSERT INTO schedules (saturday, status, version, notes, created_at, updated_at)
    VALUES (?, 'rascunho', 1, ?, ?, ?) RETURNING id`, [input.saturday, input.notes ?? null, now, now]);
  await repo.writeEntries(q, id, entries);
  await repo.addAudit(q, { scheduleId: id, username, action: 'criada', summary: `Rascunho criado com ${entries.length} serviço(s).` });
  return (await repo.loadSchedule(q, id))!;
}

async function loadForWrite(q: Q, id: number, version: number): Promise<Schedule> {
  await lockSchedules(q);
  const s = await repo.loadSchedule(q, id, true);
  if (!s) throw new HttpError(404, 'Escala não encontrada.');
  if (s.status === 'cancelada') throw new HttpError(409, 'Escala cancelada não pode ser alterada.');
  if (s.version !== version) {
    throw new HttpError(409, 'A escala foi alterada em outro dispositivo. Recarregue para ver a versão atual antes de salvar.', { currentVersion: s.version });
  }
  return s;
}

export async function updateSchedule(
  q: Q, username: string, id: number,
  input: { entries: Entry[]; version: number; reason?: string | null; notes?: string | null; action?: string },
): Promise<Schedule> {
  const s = await loadForWrite(q, id, input.version);
  if (s.status === 'confirmada' && !input.reason?.trim()) {
    throw new HttpError(400, 'Para editar uma escala confirmada, informe o motivo da alteração.');
  }
  const ctx = await weekendContext(q, s.saturday, s.id, s.entries);
  const entries = normalizeEntries(input.entries, ctx);
  const issues = validateSchedule(entries, ctx);
  assertSavable(issues);
  if (s.status === 'confirmada' && !canConfirm(issues)) {
    throw new HttpError(422, 'Uma escala confirmada não pode ficar com vagas sem preenchimento.', { issues });
  }
  const changes = diffEntries(s.entries, entries);
  await q('UPDATE schedules SET version = version + 1, updated_at = ?, notes = COALESCE(?, notes) WHERE id = ?', [nowIso(), input.notes ?? null, id]);
  await repo.writeEntries(q, id, entries);
  if (changes.length || s.status === 'confirmada') {
    await repo.addAudit(q, {
      scheduleId: id, username, action: input.action ?? (s.status === 'confirmada' ? 'edição de confirmada' : 'edição'),
      reason: input.reason, summary: changes.length ? changes.join('\n') : 'Sem mudanças nos serviços.',
      before: s.status === 'confirmada' ? s.entries : undefined, after: s.status === 'confirmada' ? entries : undefined,
    });
  }
  return (await repo.loadSchedule(q, id))!;
}

/** Revalida TODAS as regras no backend e confirma dentro de uma transação. */
export async function confirmSchedule(q: Q, username: string, id: number, version: number): Promise<{ schedule: Schedule; issues: Issue[] }> {
  const s = await loadForWrite(q, id, version);
  if (s.status === 'confirmada') throw new HttpError(409, 'A escala já está confirmada.');
  const ctx = await weekendContext(q, s.saturday, s.id, undefined); // sem tolerância: confirma com o cadastro atual
  const issues = validateSchedule(s.entries, ctx);
  if (!canConfirm(issues)) {
    throw new HttpError(422, 'Não é possível confirmar: há vagas sem preenchimento ou regras violadas.', { issues });
  }
  const now = nowIso();
  await q(`UPDATE schedules SET status = 'confirmada', version = version + 1, confirmed_at = ?, updated_at = ? WHERE id = ?`, [now, now, id]);
  await repo.addAudit(q, { scheduleId: id, username, action: 'confirmada', summary: `Escala confirmada com ${s.entries.length} serviço(s).`, after: s.entries });
  return { schedule: (await repo.loadSchedule(q, id))!, issues };
}

export async function cancelSchedule(q: Q, username: string, id: number, version: number, reason: string): Promise<Schedule> {
  const s = await loadForWrite(q, id, version);
  if (!reason.trim()) throw new HttpError(400, 'Informe o motivo do cancelamento.');
  const now = nowIso();
  await q(`UPDATE schedules SET status = 'cancelada', version = version + 1, cancelled_at = ?, cancel_reason = ?, updated_at = ? WHERE id = ?`, [now, reason, now, id]);
  await repo.addAudit(q, { scheduleId: id, username, action: 'cancelada', reason, summary: `Escala cancelada (era ${s.status}).`, before: s.entries });
  return (await repo.loadSchedule(q, id))!;
}

export type SwapField = 'driver' | 'conductor' | 'line' | 'bus';
export const SWAP_LABEL: Record<SwapField, string> = { driver: 'motoristas', conductor: 'cobradores', line: 'linhas', bus: 'ônibus' };

/** Troca um campo entre duas vagas numa única operação, validando só o estado final. */
export async function swapEntries(
  q: Q, username: string, id: number,
  input: { a: string; b: string; field: SwapField; version: number; reason?: string | null },
): Promise<Schedule> {
  const s = await repo.loadSchedule(q, id);
  if (!s) throw new HttpError(404, 'Escala não encontrada.');
  const entries = applySwap(s.entries, input.a, input.b, input.field);
  return updateSchedule(q, username, id, { entries, version: input.version, reason: input.reason, action: `troca de ${SWAP_LABEL[input.field]}` });
}

export function applySwap(entries: Entry[], a: string, b: string, field: SwapField): Entry[] {
  const ea = entries.find((e) => e.id === a);
  const eb = entries.find((e) => e.id === b);
  if (!ea || !eb || a === b) throw new HttpError(400, 'Selecione duas vagas diferentes da mesma escala.');
  const keys: Record<SwapField, (keyof Entry)[]> = {
    driver: ['driverId', 'driverName'], conductor: ['conductorId', 'conductorName'],
    line: ['lineId', 'lineCode', 'lineDescription'], bus: ['busId', 'busFleet', 'busPlate'],
  };
  return entries.map((e) => {
    if (e.id !== a && e.id !== b) return e;
    const other = e.id === a ? eb : ea;
    const copy = { ...e } as Record<string, unknown>;
    for (const k of keys[field]) copy[k] = other[k];
    return copy as unknown as Entry;
  });
}
