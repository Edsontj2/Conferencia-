import type { Express, Request } from 'express';
import { z } from 'zod';
import type { Database, Mode, Q, Row } from './db.js';
import { nowIso } from './db.js';
import { HttpError } from './schedules.js';
import { indexOccurrences } from '../shared/occurrences.js';
import { isValidDate } from '../shared/time.js';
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

export async function occurrenceIndex(q: Q, from: string, to: string): Promise<OccurrenceIndex> {
  return indexOccurrences(await listOccurrences(q, from, to), from, to);
}

export async function addOccurrence(q: Q, user: string, o: Omit<Occurrence, 'id' | 'personName'>) {
  const [p] = await q('SELECT id FROM people WHERE id = ?', [o.personId]);
  if (!p) throw new HttpError(404, 'Pessoa não encontrada.');
  const [r] = await q<{ id: number }>(`INSERT INTO occurrences (person_id, kind, date_from, date_to, double_date, note, created_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`, [o.personId, o.kind, o.dateFrom, o.dateTo, o.kind === 'sobra' ? o.doubleDate : null, o.note, nowIso(), user]);
  return Number(r.id);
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
    const id = await db.tx(modeOf(req), (q) => addOccurrence(q, userOf(req), {
      personId: b.personId, kind: b.kind, dateFrom: b.dateFrom, dateTo: b.kind === 'sobra' ? b.dateFrom : (b.dateTo ?? b.dateFrom),
      doubleDate: b.doubleDate ?? null, note: b.note,
    }));
    res.status(201).json({ id });
  });
  app.delete('/api/occurrences/:id', async (req, res) => {
    await db.tx(modeOf(req), (q) => q('DELETE FROM occurrences WHERE id = ?', [Number(req.params.id)]));
    res.json({ ok: true });
  });
}
