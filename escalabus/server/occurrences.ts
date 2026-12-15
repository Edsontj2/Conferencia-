import type { Express, Request } from 'express';
import { z } from 'zod';
import type { Database, Mode, Q, Row } from './db.js';
import { nowIso } from './db.js';
import { HttpError } from './schedules.js';
import { indexOccurrences, onVacation } from '../shared/occurrences.js';
import { regimeOff } from '../shared/week.js';
import { ensureRotation } from './rotation.js';
import * as repo from './repo.js';
import { addDays, isValidDate } from '../shared/time.js';
import type { Occurrence, OccurrenceIndex } from '../shared/types.js';

const mapOcc = (r: Row): Occurrence => ({
  id: Number(r.id), personId: Number(r.person_id), personName: String(r.person_name ?? ''), kind: r.kind as Occurrence['kind'],
  dateFrom: String(r.date_from), dateTo: String(r.date_to), doubleDate: (r.double_date as string) ?? null, note: String(r.note ?? ''),
});

/** Ocorrências que tocam o período (dias sem trabalhar ou dia da dobra dentro de [from, to]). */
export async function listOccurrences(q: Q, from: string, to: string): Promise<Occurrence[]> {
  const rows = await q(`SELECT o.*, p.name AS person_name FROM occurrences o JOIN people p ON p.id = o.person_id
    WHERE (o.date_from <= ? AND o.date_to >= ?) OR (o.double_date BETWEEN ? AND ?) ORDER BY o.date_from, p.name`, [to, from, from, to]);
  return rows.map(mapOcc);
}

/** Índice de quem não trabalha em cada dia: ausências, folgas das sobras e férias marcadas no cadastro. */
export async function occurrenceIndex(q: Q, from: string, to: string): Promise<OccurrenceIndex> {
  const idx = indexOccurrences(await listOccurrences(q, from, to), from, to);
  const vac = await q<{ id: number; ferias_de: string; ferias_ate: string }>(
    'SELECT id, ferias_de, ferias_ate FROM people WHERE ferias_de IS NOT NULL AND ferias_ate IS NOT NULL AND ferias_de <= ? AND ferias_ate >= ?', [to, from]);
  for (const v of vac) {
    const pid = Number(v.id);
    for (let d = v.ferias_de < from ? from : v.ferias_de, i = 0; d <= v.ferias_ate && d <= to && i < 400; d = addDays(d, 1), i++) {
      if (!idx.off.has(pid)) idx.off.set(pid, new Set());
      idx.off.get(pid)!.add(d);
    }
  }
  return idx;
}

const dm = (d: string) => `${['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'][new Date(`${d}T12:00:00Z`).getUTCDay()]} ${d.slice(8, 10)}/${d.slice(5, 7)}`;
const describe = (o: Pick<Occurrence, 'kind' | 'dateFrom' | 'dateTo' | 'doubleDate'>) => o.kind === 'sobra'
  ? `sobra (folga ${dm(o.dateFrom)}, dobra ${o.doubleDate ? dm(o.doubleDate) : '?'})`
  : `ausência ${o.dateFrom === o.dateTo ? dm(o.dateFrom) : `de ${dm(o.dateFrom)} a ${dm(o.dateTo)}`}`;

export type OffReason = 'ferias' | 'ausencia' | 'sobra' | 'fixa' | 'rodizio';
export interface OffItem { id: number; name: string; role: string; reason: OffReason; detail: string }
const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

/**
 * Quem folga em cada dia do período e por quê (pessoas ativas), em ordem alfabética:
 * férias, ausência, folga de sobra, folga fixa do cadastro ou rodízio do 5x2.
 */
export async function offList(q: Q, from: string, to: string): Promise<Record<string, OffItem[]>> {
  await ensureRotation(q, from, to);
  const people = (await repo.listPeople(q)).filter((p) => p.active);
  const settings = await repo.getSettings(q);
  const occ = await listOccurrences(q, from, to);
  const out: Record<string, OffItem[]> = {};
  for (let d = from, i = 0; d <= to && i < 31; d = addDays(d, 1), i++) {
    const list: OffItem[] = [];
    for (const p of people) {
      const o = occ.find((x) => x.personId === p.id && x.dateFrom <= d && x.dateTo >= d);
      const dbl = occ.some((x) => x.personId === p.id && x.doubleDate === d);
      let reason: OffReason | null = null; let detail = '';
      if (onVacation(p, d)) { reason = 'ferias'; detail = `até ${dmy(p.feriasAte!)}`; }
      else if (o?.kind === 'ausencia') { reason = 'ausencia'; detail = o.note || ''; }
      else if (o?.kind === 'sobra') { reason = 'sobra'; detail = o.doubleDate ? `dobra ${dmy(o.doubleDate)}` : ''; }
      else if (!dbl) { const r = regimeOff(p, d, settings.regime); if (r) reason = r; }
      if (reason) list.push({ id: p.id, name: p.name, role: p.role, reason, detail });
    }
    out[d] = list.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }));
  }
  return out;
}

/**
 * Registra ausência ou sobra sem duplicar: o mesmo registro de novo não é gravado (devolve o existente, duplicate = true);
 * dias de folga que se sobrepõem a outro registro da pessoa, ou dobra num dia de folga, são recusados (409).
 */
export async function addOccurrence(q: Q, user: string, o: Omit<Occurrence, 'id' | 'personName'>): Promise<{ id: number; duplicate: boolean }> {
  const [p] = await q<{ name: string }>('SELECT id, name FROM people WHERE id = ?', [o.personId]);
  if (!p) throw new HttpError(404, 'Pessoa não encontrada.');
  await q('SELECT pg_advisory_xact_lock(7300461)'); // dois pedidos ao mesmo tempo não duplicam
  const dbl = o.kind === 'sobra' ? o.doubleDate : null;
  const mine = (await q<Row>('SELECT * FROM occurrences WHERE person_id = ?', [o.personId])).map(mapOcc);
  const same = mine.find((x) => x.kind === o.kind && x.dateFrom === o.dateFrom && x.dateTo === o.dateTo && (x.doubleDate ?? null) === dbl);
  if (same) return { id: same.id, duplicate: true };
  // ausência num dia que já é folga de uma sobra: a sobra já cobre (não grava outra)
  const cover = o.kind === 'ausencia' && mine.find((x) => x.kind === 'sobra' && x.dateFrom <= o.dateFrom && x.dateTo >= o.dateTo);
  if (cover) return { id: cover.id, duplicate: true };
  // sobra num dia que só tinha ausência: a sobra substitui (folga + dobra diz mais que a ausência)
  if (o.kind === 'sobra') {
    for (const x of mine.filter((y) => y.kind === 'ausencia' && y.dateFrom === o.dateFrom && y.dateTo === o.dateTo)) {
      await q('DELETE FROM occurrences WHERE id = ?', [x.id]);
      mine.splice(mine.indexOf(x), 1);
    }
  }
  const offOverlap = (x: Occurrence) => x.dateFrom <= o.dateTo && x.dateTo >= o.dateFrom;
  const inOff = (d: string | null, x: Pick<Occurrence, 'dateFrom' | 'dateTo'>) => !!d && d >= x.dateFrom && d <= x.dateTo;
  for (const x of mine) {
    if (offOverlap(x) || inOff(dbl, x) || inOff(x.doubleDate, o) || (dbl && x.doubleDate === dbl)) {
      throw new HttpError(409, `${p.name} já tem ${describe(x)} registrada, que coincide com este pedido. Exclua ou ajuste a anterior em Faltas e sobras.`);
    }
  }
  const [r] = await q<{ id: number }>(`INSERT INTO occurrences (person_id, kind, date_from, date_to, double_date, note, created_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`, [o.personId, o.kind, o.dateFrom, o.dateTo, dbl, o.note, nowIso(), user]);
  return { id: Number(r.id), duplicate: false };
}

const occIn = z.object({
  personId: z.number().int(),
  kind: z.enum(['ausencia', 'sobra']),
  dateFrom: z.string().refine(isValidDate, 'Data inválida.'),
  dateTo: z.string().refine(isValidDate, 'Data inválida.').optional(),
  doubleDate: z.string().refine(isValidDate, 'Data inválida.').nullable().optional(),
  note: z.string().max(300).default(''),
}).superRefine((o, c) => {
  if (o.dateTo && o.dateTo < o.dateFrom) c.addIssue({ code: 'custom', message: 'A data final é antes da inicial.' });
  if (o.kind === 'sobra' && !o.doubleDate) c.addIssue({ code: 'custom', message: 'Na sobra, informe o dia em que a pessoa dobra.' });
  if (o.kind === 'sobra' && o.doubleDate && o.doubleDate >= o.dateFrom && o.doubleDate <= (o.dateTo ?? o.dateFrom)) {
    c.addIssue({ code: 'custom', message: 'O dia da dobra precisa ser diferente do dia da folga.' });
  }
});

export function registerOccurrenceRoutes(app: Express, db: Database, modeOf: (req: Request) => Mode, userOf: (req: Request) => string,
  parse: <T>(s: z.ZodType<T>, d: unknown) => T) {
  app.get('/api/occurrences', async (req, res) => {
    const from = String(req.query.from ?? ''); const to = String(req.query.to ?? '');
    if (!isValidDate(from) || !isValidDate(to)) throw new HttpError(400, 'Período inválido.');
    res.json(await db.tx(modeOf(req), (q) => listOccurrences(q, from, to)));
  });
  app.post('/api/occurrences', async (req, res) => {
    const b = parse(occIn, req.body);
    const r = await db.tx(modeOf(req), (q) => addOccurrence(q, userOf(req), {
      personId: b.personId, kind: b.kind, dateFrom: b.dateFrom, dateTo: b.kind === 'sobra' ? b.dateFrom : (b.dateTo ?? b.dateFrom),
      doubleDate: b.doubleDate ?? null, note: b.note,
    }));
    if (r.duplicate) throw new HttpError(409, 'Este registro já existe em Faltas e sobras.');
    res.status(201).json({ id: r.id });
  });
  app.delete('/api/occurrences/:id', async (req, res) => {
    await db.tx(modeOf(req), (q) => q('DELETE FROM occurrences WHERE id = ?', [Number(req.params.id)]));
    res.json({ ok: true });
  });
}
