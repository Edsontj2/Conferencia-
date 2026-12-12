import { addDays } from './time.js';
import type { Occurrence, OccurrenceIndex } from './types.js';

export const emptyOccurrences = (): OccurrenceIndex => ({ off: new Map(), double: new Map() });

/** Indexa as ocorrências por pessoa e data (só as datas dentro de [from, to]). */
export function indexOccurrences(list: Occurrence[], from: string, to: string): OccurrenceIndex {
  const out = emptyOccurrences();
  const add = (m: Map<number, Set<string>>, pid: number, d: string) => {
    if (d < from || d > to) return;
    if (!m.has(pid)) m.set(pid, new Set());
    m.get(pid)!.add(d);
  };
  for (const o of list) {
    let d = o.dateFrom < from ? from : o.dateFrom;
    for (let i = 0; d <= o.dateTo && d <= to && i < 400; i++, d = addDays(d, 1)) add(out.off, o.personId, d);
    if (o.kind === 'sobra' && o.doubleDate) add(out.double, o.personId, o.doubleDate);
  }
  return out;
}

/** Junta ausências pontuais (ex.: pedidas ao assistente) ao índice. */
export function mergeOff(idx: OccurrenceIndex, extra?: Map<number, Set<string>>): OccurrenceIndex {
  if (!extra?.size) return idx;
  const off = new Map([...idx.off].map(([k, v]) => [k, new Set(v)]));
  for (const [pid, ds] of extra) { if (!off.has(pid)) off.set(pid, new Set()); for (const d of ds) off.get(pid)!.add(d); }
  return { off, double: idx.double };
}

/** Está de férias na data (marcador de/até no cadastro da pessoa)? */
export const onVacation = (p: { feriasDe?: string | null; feriasAte?: string | null }, date: string) =>
  !!p.feriasDe && !!p.feriasAte && date >= p.feriasDe && date <= p.feriasAte;

export const OCC_LABEL: Record<Occurrence['kind'], string> = { ausencia: 'Ausência', sobra: 'Sobra' };
