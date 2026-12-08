import type { Express, Request } from 'express';
import type { Database, Mode, Q } from './db.js';
import { addDays, fmtDate, nextSaturday, todayLocal, weekdayOf } from '../shared/time.js';
import { mondayOf } from '../shared/week.js';
import { listOccurrences } from './occurrences.js';

export interface Notice { id: string; level: 'err' | 'warn' | 'info'; title: string; text: string; to: string }

const dm = (d: string) => fmtDate(d).slice(0, 5);

/** Avisos do painel: escalas pendentes, vagas abertas, faltas e sobras próximas, acessos da equipe. */
export async function buildNotices(q: Q, today: string): Promise<Notice[]> {
  const out: Notice[] = [];
  const wd = weekdayOf(today);

  // fim de semana (o atual, se hoje é sábado ou domingo)
  const sat = wd === 0 ? addDays(today, -1) : nextSaturday(today);
  const [ws] = await q<{ id: number; status: string }>(`SELECT id, status FROM schedules WHERE saturday = ? AND status <> 'cancelada'`, [sat]);
  if (!ws) {
    out.push({ id: `fds-sem-${sat}`, level: wd >= 4 || wd === 0 ? 'err' : 'warn', title: `Fim de semana ${dm(sat)} sem escala`, text: 'Gere ou importe a escala de sábado e domingo.', to: `/escala?sabado=${sat}` });
  } else {
    const [{ n }] = await q<{ n: number }>(`SELECT COALESCE(SUM((CASE WHEN driver_id IS NULL THEN 1 ELSE 0 END) + (CASE WHEN conductor_id IS NULL THEN 1 ELSE 0 END)), 0) AS n FROM schedule_entries WHERE schedule_id = ?`, [ws.id]);
    if (Number(n) > 0) out.push({ id: `fds-vagas-${sat}-${n}`, level: 'warn', title: `${n} vaga(s) aberta(s) no fim de semana ${dm(sat)}`, text: 'Complete motoristas e cobradores.', to: `/escala?sabado=${sat}` });
    if (ws.status === 'rascunho') out.push({ id: `fds-rasc-${sat}`, level: 'warn', title: `Escala de ${dm(sat)} em rascunho`, text: 'Confira e confirme para liberar ao app da equipe.', to: `/escala?sabado=${sat}` });
  }

  // semana (seg a sex): a atual até quinta; a próxima a partir de quinta
  const mon = mondayOf(today);
  const weeks = wd >= 1 && wd <= 3 ? [mon] : wd === 4 || wd === 5 ? [mon, addDays(mon, 7)] : [wd === 0 ? addDays(today, 1) : addDays(mon, 7)];
  for (const m of weeks) {
    const [w] = await q<{ status: string }>(`SELECT status FROM week_schedules WHERE monday = ? AND status <> 'cancelada'`, [m]);
    if (!w) out.push({ id: `sem-sem-${m}`, level: m === mon && wd >= 1 && wd <= 5 ? 'err' : 'warn', title: `Semana de ${dm(m)} sem escala`, text: 'Monte a escala de segunda a sexta.', to: '/semana' });
    else if (w.status === 'rascunho') out.push({ id: `sem-rasc-${m}`, level: 'warn', title: `Semana de ${dm(m)} em rascunho`, text: 'Confirme a escala da semana.', to: '/semana' });
  }

  // faltas e sobras dos próximos 7 dias
  const occ = await listOccurrences(q, today, addDays(today, 7));
  for (const o of occ.slice(0, 10)) {
    const period = o.dateFrom === o.dateTo ? dm(o.dateFrom) : `${dm(o.dateFrom)} a ${dm(o.dateTo)}`;
    out.push(o.kind === 'sobra'
      ? { id: `occ-${o.id}`, level: 'info', title: `Sobra: ${o.personName}`, text: `Folga ${period}${o.doubleDate ? `, dobra ${dm(o.doubleDate)}` : ''}${o.note ? ` · ${o.note}` : ''}`, to: '/ocorrencias' }
      : { id: `occ-${o.id}`, level: 'info', title: `Ausência: ${o.personName}`, text: `${period}${o.note ? ` · ${o.note}` : ''}`, to: '/ocorrencias' });
  }
  return out;
}

/** Acessos do app da equipe (só no banco real). */
export async function employeeNotices(q: Q, today: string): Promise<Notice[]> {
  const out: Notice[] = [];
  const unl = await q<{ id: number }>('SELECT id FROM employee_accounts WHERE person_id IS NULL ORDER BY id');
  if (unl.length) out.push({ id: `emp-sem-vinculo-${unl.map((r) => r.id).join('.')}`, level: 'warn', title: `${unl.length} funcionário(s) sem vínculo`, text: 'Vincule o acesso ao nome na escala em Configurações → Acessos da equipe.', to: '/configuracoes' });
  const recent = await q<{ id: number; full_name: string; created_at: string }>('SELECT id, full_name, created_at FROM employee_accounts WHERE created_at >= ? ORDER BY created_at DESC LIMIT 5', [addDays(today, -3)]);
  for (const r of recent) out.push({ id: `emp-novo-${r.id}`, level: 'info', title: 'Novo acesso no app da equipe', text: String(r.full_name), to: '/configuracoes' });
  return out;
}

export function registerNotificationRoutes(app: Express, db: Database, mode: (req: Request) => Mode, isAdmin: (req: Request) => boolean) {
  app.get('/api/notifications', async (req, res) => {
    const today = typeof req.query.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.today) ? req.query.today : todayLocal();
    const list = await db.tx(mode(req), (q) => buildNotices(q, today));
    if (isAdmin(req) && mode(req) === 'real') list.push(...await db.tx('real', (q) => employeeNotices(q, today)));
    const order = { err: 0, warn: 1, info: 2 };
    res.json(list.sort((a, b) => order[a.level] - order[b.level]));
  });
}
