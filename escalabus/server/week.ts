import type { Express, Request } from 'express';
import { z } from 'zod';
import type { Database, Mode, Q, Row } from './db.js';
import { nowIso } from './db.js';
import { createSchedule, generate as generateWeekend, HttpError, updateSchedule, vacancyOffKind } from './schedules.js';
import { indexConfirmed } from '../shared/rules.js';
import { ensureRotation } from './rotation.js';
import * as repo from './repo.js';
import { addDays, isValidDate, weekdayOf } from '../shared/time.js';
import { matchPerson } from '../shared/extras.js';
import {
  fillVacancies, generateWeek, hoursByPerson, mondayOf, newWeekId, regimeDays, regimeOff, prevKey, sortWeek, validateWeek, weekCanConfirm, weekSlots, type PreviousMap, type WeekContext,
} from '../shared/week.js';
import { occurrenceIndex, offList } from './occurrences.js';
import { mergeOff, onVacation } from '../shared/occurrences.js';
import type { Person, WeekEntry, WeekPin, WeekSchedule } from '../shared/types.js';

const n = (v: unknown) => (v == null ? null : Number(v));
export const mapWeekEntry = (r: Row): WeekEntry => ({
  id: String(r.uid), date: String(r.date), serviceId: n(r.service_id), seq: String(r.seq ?? ''), lineCode: String(r.line_code ?? ''),
  busFleet: String(r.bus_fleet ?? ''), startTime: String(r.start_time ?? ''), endTime: String(r.end_time ?? ''), shiftName: String(r.shift_name ?? ''),
  driverId: n(r.driver_id), driverName: String(r.driver_name ?? ''), conductorId: n(r.conductor_id), conductorName: String(r.conductor_name ?? ''),
  pinned: Number(r.pinned) === 1, note: String(r.note ?? ''),
});

export async function loadWeek(q: Q, id: number): Promise<WeekSchedule | null> {
  const [r] = await q('SELECT * FROM week_schedules WHERE id = ?', [id]);
  if (!r) return null;
  const entries = (await q('SELECT * FROM week_entries WHERE schedule_id = ? ORDER BY position', [id])).map(mapWeekEntry);
  return {
    id: Number(r.id), monday: String(r.monday), status: r.status as WeekSchedule['status'], version: Number(r.version), source: String(r.source),
    notes: (r.notes as string) ?? null, createdAt: String(r.created_at), updatedAt: String(r.updated_at), updatedBy: (r.updated_by as string) ?? null,
    confirmedAt: (r.confirmed_at as string) ?? null, entries,
  };
}
export async function openWeek(q: Q, monday: string) {
  const [r] = await q<{ id: number }>("SELECT id FROM week_schedules WHERE monday = ? AND status <> 'cancelada'", [monday]);
  return r ? loadWeek(q, Number(r.id)) : null;
}

/** Sábado e domingo desta semana na escala de fim de semana (rascunho ou confirmada). */
async function weekendWork(q: Q, monday: string) {
  const rows = await q<{ date: string; driver_id: number | null; conductor_id: number | null }>(
    `SELECT e.date, e.driver_id, e.conductor_id FROM schedule_entries e JOIN schedules s ON s.id = e.schedule_id
     WHERE s.status <> 'cancelada' AND e.date IN (?, ?)`, [addDays(monday, 5), addDays(monday, 6)]);
  const m = new Map<number, Set<string>>();
  for (const r of rows) for (const id of [r.driver_id, r.conductor_id]) {
    if (id == null) continue;
    if (!m.has(Number(id))) m.set(Number(id), new Set());
    m.get(Number(id))!.add(r.date);
  }
  return m;
}

export async function weekContext(q: Q, monday: string): Promise<WeekContext & { peopleList: Person[] }> {
  await ensureRotation(q, monday);
  const peopleList = await repo.listPeople(q);
  return {
    monday, people: new Map(peopleList.map((p) => [p.id, p])), settings: await repo.getSettings(q), weekendWork: await weekendWork(q, monday), peopleList,
    occ: await occurrenceIndex(q, monday, addDays(monday, 6)),
  };
}

/** Liga nomes digitados ao cadastro e completa os nomes a partir dos ids. */
export function resolveNames(entries: WeekEntry[], people: Person[]): WeekEntry[] {
  const pm = new Map(people.map((p) => [p.id, p]));
  return entries.map((e) => {
    const out = { ...e, driverName: e.driverName.trim().toUpperCase(), conductorName: e.conductorName.trim().toUpperCase() };
    for (const [idK, nameK, role] of [['driverId', 'driverName', 'motorista'], ['conductorId', 'conductorName', 'cobrador']] as const) {
      const id = out[idK];
      const name = out[nameK];
      if (id != null && pm.has(id) && (!name || pm.get(id)!.name.trim().toUpperCase() === name)) { out[nameK] = pm.get(id)!.name; continue; }
      if (!name) { out[idK] = null; continue; }
      out[idK] = matchPerson(name, people.filter((p) => p.active || p.id === id), role);
      if (out[idK] != null) out[nameK] = pm.get(out[idK]!)!.name;
    }
    return out;
  });
}

/** Última escala da semana gerada antes desta (qualquer status, exceto cancelada), para repetir onde nada mudou. */
export async function previousWeek(q: Q, monday: string): Promise<{ monday: string | null; map: PreviousMap }> {
  const [r] = await q<{ id: number; monday: string }>(
    "SELECT id, monday FROM week_schedules WHERE monday < ? AND status <> 'cancelada' ORDER BY monday DESC, id DESC LIMIT 1", [monday]);
  const map: PreviousMap = new Map();
  if (!r) return { monday: null, map };
  for (const e of (await loadWeek(q, Number(r.id)))?.entries ?? []) {
    if (e.serviceId == null) continue;
    const k = prevKey(e.date, e.serviceId);
    if (!map.has(k)) map.set(k, { driverId: e.driverId, conductorId: e.conductorId });
  }
  return { monday: String(r.monday), map };
}

/** Monta a semana com as regras: repete a anterior, aplica ocorrências (ausência/sobra), fixações e ausências pontuais. */
export async function buildWeek(q: Q, monday: string, opts: { pins?: WeekPin[]; exclusions?: Map<number, Set<string>>; slots?: WeekEntry[]; keepAssigned?: boolean; seed?: number; ignoreWeekend?: boolean; fillDays?: Set<string> } = {}) {
  const ctx = await weekContext(q, monday);
  // semana completa: o rascunho do fim de semana vai ser refeito em seguida, então não limita a semana
  if (opts.ignoreWeekend) ctx.weekendWork = new Map();
  const slots = opts.slots ?? weekSlots(monday, await repo.listServices(q), await repo.listLines(q), await repo.listBuses(q));
  const prev = opts.keepAssigned ? { monday: null, map: new Map() as PreviousMap } : await previousWeek(q, monday);
  const occ = mergeOff(ctx.occ!, opts.exclusions);
  const r = generateWeek({
    monday, slots, people: ctx.peopleList, settings: ctx.settings, weekendWork: ctx.weekendWork,
    previous: prev.map, pins: opts.pins, exclusions: occ.off, doubles: occ.double, keepAssigned: opts.keepAssigned, seed: opts.seed,
  });
  // a escala tem que sair completa: vaga que sobrou vai para outro turno, folga do rodízio trocada ou dobra
  if (r.unfilled) {
    const settings = await repo.getSettings(q);
    const wknd = opts.ignoreWeekend ? null : await repo.openScheduleForWeekend(q, addDays(monday, 5));
    const mine = new Set<object>(r.entries);
    fillVacancies({
      week: r.entries, weekend: wknd?.entries ?? [], people: ctx.peopleList, regime: settings.regime, allowOutsideShift: settings.allowOutsideShift !== false,
      editable: (e) => mine.has(e) && (!opts.fillDays || opts.fillDays.has(e.date)), offKind: vacancyOffKind(settings, occ), doubles: occ.double,
    });
    r.unfilled = r.entries.filter((e) => !opts.fillDays || opts.fillDays.has(e.date)).reduce((t, e) => t + (e.driverId == null ? 1 : 0) + (e.conductorId == null ? 1 : 0), 0);
  }
  return { ...r, ctx, basedOn: prev.monday };
}

/**
 * Gera só alguns dias da semana (ex.: quinta e sexta, por causa de um atestado), sem mexer nos outros.
 * Nos dias escolhidos mantém quem já está escalado, tira quem tem falta/sobra/férias e preenche as vagas
 * com a prioridade de sempre (quem dobra, pessoas normais, folguista). Parte do que está na tela (base)
 * ou da escala salva; dia sem nenhum serviço recebe os serviços cadastrados. Não grava.
 */
export async function proposeWeekDays(q: Q, monday: string, days: string[], base?: WeekEntry[], seed?: number) {
  const week = new Set(Array.from({ length: 7 }, (_, i) => addDays(monday, i)));
  const sel = new Set(days.filter((d) => week.has(d)));
  if (!sel.size) throw new HttpError(400, 'Escolha pelo menos um dia desta semana.');
  const peopleList = await repo.listPeople(q);
  const current = base?.length ? resolveNames(base, peopleList) : (await openWeek(q, monday))?.entries ?? [];
  const fresh = weekSlots(monday, await repo.listServices(q), await repo.listLines(q), await repo.listBuses(q));
  // dia escolhido sem nenhuma linha na escala atual: entra com os serviços cadastrados
  const slots = [...current, ...fresh.filter((e) => sel.has(e.date) && !current.some((c) => c.date === e.date))];
  const r = await buildWeek(q, monday, { slots, keepAssigned: true, seed, fillDays: sel });
  const before = new Map(current.map((e) => [e.id, e]));
  const picked = r.entries.filter((e) => sel.has(e.date));
  const entries = sortWeek([...current.filter((e) => !sel.has(e.date)), ...picked]);
  let changed = 0;
  for (const e of picked) {
    const o = before.get(e.id);
    if (!o) continue;
    if (o.driverId !== e.driverId) changed++;
    if (o.conductorId !== e.conductorId) changed++;
  }
  const unfilled = picked.reduce((t, e) => t + (e.driverId == null ? 1 : 0) + (e.conductorId == null ? 1 : 0), 0);
  return { entries, unfilled, changed, kept: 0, basedOn: null, days: [...sel].sort(), pinProblems: [] as string[], issues: validateWeek(entries, r.ctx) };
}

/**
 * Semana completa (segunda a domingo) de uma vez: monta a escala da semana, depois a do fim de semana já
 * sabendo quem trabalha de segunda a sexta (limite do regime: 5 dias no 5x2), e salva as duas como rascunho.
 * Escala confirmada não é mexida (vem como aviso).
 */
export async function generateFullWeek(q: Q, user: string, monday: string, seed?: number) {
  const saturday = addDays(monday, 5);
  const notes: string[] = [];
  const settings = await repo.getSettings(q);
  const limit = regimeDays(settings.regime);
  const existing = await openWeek(q, monday);
  let week: { entries: WeekEntry[]; unfilled: number } | null = null;
  let weekId: number | null = null;
  if (existing?.status === 'confirmada') notes.push('A escala da semana já está confirmada: foi mantida como está.');
  else {
    const wknd = await repo.openScheduleForWeekend(q, saturday);
    const g = await buildWeek(q, monday, { seed, ignoreWeekend: wknd?.status !== 'confirmada' });
    const saved = await saveWeek(q, user, { monday, entries: g.entries, id: existing?.id ?? null, source: 'automatico', notes: existing?.notes ?? null });
    weekId = saved.id;
    week = { entries: saved.entries, unfilled: g.unfilled };
  }
  let weekend: { entries: number; unfilled: number } | null = null;
  const w = await generateWeekend(q, saturday, seed);
  // vaga que sobrou (semana ou fim de semana): troca dias e folgas do rodízio para cobrir, sem passar do limite do regime
  const weekendOpen = w.existing?.status !== 'confirmada';
  if (week && (week.unfilled || (weekendOpen && w.unfilled.length))) {
    const people = await repo.listPeople(q);
    const occ = await occurrenceIndex(q, monday, addDays(monday, 6));
    const other = await repo.confirmedWorkBetween(q, addDays(saturday, -7), addDays(saturday, 8), w.existing?.id ?? null);
    const n = fillVacancies({
      week: week.entries, weekend: w.entries, people, regime: settings.regime, allowOutsideShift: settings.allowOutsideShift !== false,
      editable: weekendOpen ? undefined : (e) => week!.entries.includes(e as WeekEntry),
      offKind: vacancyOffKind(settings, occ, indexConfirmed(other)), doubles: occ.double,
    });
    if (n) {
      await saveWeek(q, user, { monday, entries: week.entries, id: weekId, source: 'automatico', notes: existing?.notes ?? null });
      week.unfilled = week.entries.reduce((t, e) => t + (e.driverId == null ? 1 : 0) + (e.conductorId == null ? 1 : 0), 0);
      w.unfilled = w.unfilled.filter((u) => { const e = w.entries.find((x) => x.id === u.entryId); return !e || (u.role === 'driver' ? e.driverId : e.conductorId) == null; });
    }
  }
  if (w.existing?.status === 'confirmada') notes.push('A escala do fim de semana já está confirmada: foi mantida como está.');
  else if (!w.entries.length) notes.push('Não há serviços de sábado/domingo cadastrados.');
  else {
    try {
      const saved = w.existing
        ? await updateSchedule(q, user, w.existing.id, { entries: w.entries, version: w.existing.version, action: 'semana completa' })
        : await createSchedule(q, user, { saturday, entries: w.entries });
      weekend = { entries: saved.entries.length, unfilled: w.unfilled.length };
    } catch (e) { notes.push(`Fim de semana não foi salvo: ${e instanceof Error ? e.message : String(e)}`); }
  }
  // conferência: dias trabalhados por pessoa de segunda a domingo
  const days = new Map<number, Set<string>>();
  const add = (pid: number | null, d: string) => { if (pid == null) return; if (!days.has(pid)) days.set(pid, new Set()); days.get(pid)!.add(d); };
  for (const e of (await openWeek(q, monday))?.entries ?? []) { add(e.driverId, e.date); add(e.conductorId, e.date); }
  for (const e of (await repo.openScheduleForWeekend(q, saturday))?.entries ?? []) { add(e.driverId, e.date); add(e.conductorId, e.date); }
  const counts = [...days.values()].map((x) => x.size);
  return {
    monday, saturday, notes, week, weekend, limit, regime: settings.regime ?? '6x1',
    people: counts.length, full: counts.filter((n) => n === limit).length, over: counts.filter((n) => n > limit).length,
  };
}

/** Gera a proposta da semana (não grava). */
export async function proposeWeek(q: Q, monday: string, pins: WeekPin[] = [], seed?: number) {
  const { ctx, ...r } = await buildWeek(q, monday, { pins, seed });
  return { ...r, issues: validateWeek(r.entries, ctx) };
}

async function writeEntries(q: Q, id: number, entries: WeekEntry[]) {
  await q('DELETE FROM week_entries WHERE schedule_id = ?', [id]);
  const list = sortWeek(entries);
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    const params: unknown[] = [];
    const values = chunk.map((e, k) => {
      params.push(e.id || newWeekId(), id, i + k, e.date, e.serviceId, e.seq, e.lineCode, e.busFleet, e.startTime, e.endTime, e.shiftName,
        e.driverId, e.driverName, e.conductorId, e.conductorName, e.pinned ? 1 : 0, e.note ?? '');
      return '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
    });
    await q(`INSERT INTO week_entries (uid, schedule_id, position, date, service_id, seq, line_code, bus_fleet, start_time, end_time, shift_name,
      driver_id, driver_name, conductor_id, conductor_name, pinned, note) VALUES ${values.join(', ')}`, params);
  }
}

/** Grava (cria ou substitui o rascunho/confirmada da semana). Usado pela tela, pelo assistente e pela rotina de segunda. */
export async function saveWeek(q: Q, user: string, input: { monday: string; entries: WeekEntry[]; notes?: string | null; source?: string; version?: number; id?: number | null }) {
  await q('SELECT pg_advisory_xact_lock(7300453)');
  const people = await repo.listPeople(q);
  const entries = resolveNames(input.entries, people).filter((e) => isValidDate(e.date));
  const now = nowIso();
  let id = input.id ?? null;
  if (id == null) {
    if (await openWeek(q, input.monday)) throw new HttpError(409, 'Já existe uma escala desta semana. Abra-a para editar.');
    const [r] = await q<{ id: number }>(`INSERT INTO week_schedules (monday, status, version, source, notes, created_at, updated_at, updated_by)
      VALUES (?, 'rascunho', 1, ?, ?, ?, ?, ?) RETURNING id`, [input.monday, input.source ?? 'manual', input.notes ?? null, now, now, user]);
    id = Number(r.id);
  } else {
    const cur = await loadWeek(q, id);
    if (!cur || cur.status === 'cancelada') throw new HttpError(404, 'Escala não encontrada.');
    if (input.version != null && input.version !== cur.version) {
      throw new HttpError(409, `Outra pessoa salvou esta escala (${cur.updatedBy ?? ''}). Recarregue para ver a versão atual.`);
    }
    await q('UPDATE week_schedules SET version = version + 1, notes = ?, updated_at = ?, updated_by = ?, source = ? WHERE id = ?',
      [input.notes ?? cur.notes, now, user, input.source ?? cur.source, id]);
  }
  await writeEntries(q, id, entries);
  return (await loadWeek(q, id))!;
}

const entryIn = z.object({
  id: z.string().max(60), date: z.string().refine(isValidDate), serviceId: z.number().int().nullable(), seq: z.string().max(20),
  lineCode: z.string().max(30), busFleet: z.string().max(30), startTime: z.string().max(10), endTime: z.string().max(10), shiftName: z.string().max(40),
  driverId: z.number().int().nullable(), driverName: z.string().max(120), conductorId: z.number().int().nullable(), conductorName: z.string().max(120),
  pinned: z.boolean().optional(), note: z.string().max(200).optional(),
});
const pinIn = z.object({
  personId: z.number().int(), role: z.enum(['driver', 'conductor']).optional(), dates: z.array(z.string().refine(isValidDate)).max(7),
  serviceId: z.number().int().nullable().optional(), lineCode: z.string().max(30).optional(), startTime: z.string().max(5).optional(), endTime: z.string().max(5).optional(),
});
const mondayIn = z.string().refine((d) => isValidDate(d) && weekdayOf(d) === 1, 'A semana começa na segunda-feira.');

export function registerWeekRoutes(app: Express, db: Database, modeOf: (req: Request) => Mode, userOf: (req: Request) => string,
  parse: <T>(s: z.ZodType<T>, d: unknown) => T) {
  const data = <T>(req: Request, fn: (q: Q) => Promise<T>) => db.tx(modeOf(req), fn);

  app.get('/api/week/:monday', async (req, res) => {
    const monday = parse(mondayIn, req.params.monday);
    const out = await data(req, async (q) => {
      const schedule = await openWeek(q, monday);
      const ctx = await weekContext(q, monday);
      return {
        monday, schedule, issues: schedule ? validateWeek(schedule.entries, ctx) : [],
        weekendDays: Object.fromEntries([...ctx.weekendWork].map(([k, v]) => [k, [...v]])),
        settings: { regime: ctx.settings.regime, dailyHours: ctx.settings.dailyHours },
        off: await offList(q, monday, addDays(monday, 4)),
      };
    });
    res.json(out);
  });

  app.get('/api/weeks', async (req, res) => {
    const rows = await data(req, (q) => q(`SELECT s.id, s.monday, s.status, s.source, s.updated_at, s.updated_by,
      (SELECT COUNT(*) FROM week_entries e WHERE e.schedule_id = s.id) AS n FROM week_schedules s ORDER BY s.monday DESC, s.id DESC LIMIT 100`));
    res.json(rows.map((r) => ({ id: Number(r.id), monday: r.monday, status: r.status, source: r.source, updatedAt: r.updated_at, updatedBy: r.updated_by, entries: Number(r.n) })));
  });

  app.post('/api/week/generate', async (req, res) => {
    const b = parse(z.object({
      monday: mondayIn, pins: z.array(pinIn).max(100).optional(), seed: z.number().int().optional(),
      // só alguns dias (ex.: quinta e sexta), mantendo o resto da semana; entries = o que está na tela
      days: z.array(z.string().refine(isValidDate)).max(7).optional(), entries: z.array(entryIn).max(2000).optional(),
    }), req.body);
    if (b.days?.length) { res.json(await data(req, (q) => proposeWeekDays(q, b.monday, b.days!, b.entries, b.seed))); return; }
    res.json(await data(req, (q) => proposeWeek(q, b.monday, b.pins, b.seed)));
  });

  /** Semana completa (segunda a domingo): gera e salva a escala da semana e a do fim de semana juntas. */
  app.post('/api/week/full', async (req, res) => {
    const b = parse(z.object({ monday: mondayIn, seed: z.number().int().optional() }), req.body);
    res.json(await data(req, (q) => generateFullWeek(q, userOf(req), b.monday, b.seed)));
  });

  app.post('/api/week/validate', async (req, res) => {
    const b = parse(z.object({ monday: mondayIn, entries: z.array(entryIn).max(2000) }), req.body);
    res.json(await data(req, async (q) => {
      const ctx = await weekContext(q, b.monday);
      const entries = resolveNames(b.entries, ctx.peopleList);
      return { entries, issues: validateWeek(entries, ctx) };
    }));
  });

  app.post('/api/week', async (req, res) => {
    const b = parse(z.object({ monday: mondayIn, entries: z.array(entryIn).max(2000), notes: z.string().max(1000).nullable().optional(), source: z.string().max(30).optional() }), req.body);
    res.status(201).json(await data(req, (q) => saveWeek(q, userOf(req), b)));
  });

  app.put('/api/week/:id', async (req, res) => {
    const b = parse(z.object({ version: z.number().int(), entries: z.array(entryIn).max(2000), notes: z.string().max(1000).nullable().optional() }), req.body);
    res.json(await data(req, async (q) => {
      const cur = await loadWeek(q, Number(req.params.id));
      if (!cur) throw new HttpError(404, 'Escala não encontrada.');
      return saveWeek(q, userOf(req), { ...b, monday: cur.monday, id: cur.id });
    }));
  });

  app.post('/api/week/:id/confirm', async (req, res) => {
    res.json(await data(req, async (q) => {
      const cur = await loadWeek(q, Number(req.params.id));
      if (!cur || cur.status === 'cancelada') throw new HttpError(404, 'Escala não encontrada.');
      const ctx = await weekContext(q, cur.monday);
      const issues = validateWeek(cur.entries, ctx);
      if (!weekCanConfirm(issues)) throw new HttpError(422, 'Resolva os erros e as vagas vazias antes de confirmar.', { issues });
      await q("UPDATE week_schedules SET status = 'confirmada', confirmed_at = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?",
        [nowIso(), nowIso(), userOf(req), cur.id]);
      return loadWeek(q, cur.id);
    }));
  });

  app.post('/api/week/:id/reopen', async (req, res) => {
    res.json(await data(req, async (q) => {
      await q("UPDATE week_schedules SET status = 'rascunho', confirmed_at = NULL, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND status = 'confirmada'",
        [nowIso(), userOf(req), Number(req.params.id)]);
      return loadWeek(q, Number(req.params.id));
    }));
  });

  app.post('/api/week/:id/cancel', async (req, res) => {
    await data(req, (q) => q("UPDATE week_schedules SET status = 'cancelada', cancelled_at = ?, updated_at = ?, updated_by = ? WHERE id = ?",
      [nowIso(), nowIso(), userOf(req), Number(req.params.id)]));
    res.json({ ok: true });
  });

  /** Horas por pessoa no período (escalas semanais + fim de semana, exceto canceladas). */
  app.get('/api/hours', async (req, res) => {
    const from = String(req.query.from ?? mondayOf(new Date().toISOString().slice(0, 10)));
    const to = String(req.query.to ?? addDays(from, 6));
    if (!isValidDate(from) || !isValidDate(to)) throw new HttpError(400, 'Período inválido.');
    res.json(await data(req, async (q) => {
      const settings = await repo.getSettings(q);
      const week = await q<Row>(`SELECT e.* FROM week_entries e JOIN week_schedules s ON s.id = e.schedule_id WHERE s.status <> 'cancelada' AND e.date BETWEEN ? AND ?`, [from, to]);
      const wknd = await q<Row>(`SELECT e.* FROM schedule_entries e JOIN schedules s ON s.id = e.schedule_id WHERE s.status <> 'cancelada' AND e.date BETWEEN ? AND ?`, [from, to]);
      const items = [...week.map(mapWeekEntry), ...wknd.map((r) => ({
        date: String(r.date), startTime: String(r.start_time), endTime: String(r.end_time),
        driverId: n(r.driver_id), driverName: String(r.driver_name), conductorId: n(r.conductor_id), conductorName: String(r.conductor_name),
      }))];
      const people = await repo.listPeople(q);
      const hours = hoursByPerson(items, settings.dailyHours ?? 6);
      const worked = new Set(hours.map((h) => h.personId));
      return {
        from, to, dailyHours: settings.dailyHours ?? 6, regime: settings.regime ?? '6x1', hours,
        vacancies: items.reduce((t, e) => t + (e.driverId == null ? 1 : 0) + (e.conductorId == null ? 1 : 0), 0),
        services: items.length,
        idle: people.filter((p) => p.active && !worked.has(p.id)).map((p) => ({ id: p.id, name: p.name, role: p.role })),
        quinzena: people.filter((p) => p.active && p.quinzena).map((p) => ({ id: p.id, name: p.name, until: p.quinzenaUntil ?? null })),
      };
    }));
  });
}
