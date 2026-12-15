import type { Q } from './db.js';
import * as repo from './repo.js';
import { mondayOf, planRotation, setRotationPlan } from '../shared/week.js';
import { addDays } from '../shared/time.js';

/**
 * Calcula e registra o plano de folgas do rodízio 5x2 da(s) semana(s) que cobrem [from, to], pela necessidade de
 * cada dia (cadastro de pessoas + serviços ativos). Chamado antes de gerar, validar ou listar folgas.
 * Devolve o plano da primeira semana como objeto (para mandar à tela).
 */
export async function ensureRotation(q: Q, from: string, to = from): Promise<Record<string, string[]> | undefined> {
  const settings = await repo.getSettings(q);
  if (settings.regime !== '5x2') return undefined;
  const people = await repo.listPeople(q);
  const lines = new Map((await repo.listLines(q)).map((l) => [l.id, l]));
  const services = (await repo.listServices(q)).filter((s) => s.active && lines.get(s.lineId)?.active);
  let first: Record<string, string[]> | undefined;
  for (let m = mondayOf(from), i = 0; m <= to && i < 8; m = addDays(m, 7), i++) {
    const plan = planRotation(m, people, services);
    setRotationPlan(m, plan);
    if (!first) first = Object.fromEntries([...plan].map(([k, v]) => [String(k), v]));
  }
  return first;
}
