import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { sendPendingPush } from '../server/push';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase, type Database } from '../server/db';
import type { Entry } from '../shared/types';
import { parseTable } from '../shared/extras';

let db: Database;
let agent: ReturnType<typeof request.agent>;
const H = { 'X-Requested-With': 'EscalaBus' };

/** Estes testes cobrem a regra de alternância do fim de semana (desligada por padrão desde a repetição da escala). */
const alternationOn = (d: Database) => d.tx('real', (q) => q("INSERT INTO settings (key, value) VALUES ('weekendAlternation', 'true') ON CONFLICT (key) DO UPDATE SET value = excluded.value"));

/** Postgres embutido (PGlite) em memória: mesmo SQL do Supabase. */
async function setup() {
  db = await openDatabase();
  const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
  await prepareDatabase(opts);
  await alternationOn(db);
  const app = createApp(opts);
  agent = request.agent(app);
  await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
  return app;
}
const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);
const put = (url: string, body: unknown) => agent.put(url).set(H).send(body as object);

async function seedBasic() {
  const ids: Record<string, number> = {};
  for (const [k, name, role, a, b] of [
    ['m1', 'Motorista Um', 'motorista', '00:00', '00:00'], ['m2', 'Motorista Dois', 'motorista', '00:00', '00:00'],
    ['c1', 'Cobrador Um', 'cobrador', '00:00', '00:00'], ['c2', 'Cobrador Dois', 'cobrador', '00:00', '00:00'],
  ] as const) {
    ids[k] = (await post('/api/people', { name, role, shiftName: 'Geral', availStart: a, availEnd: b, whatsapp: null, active: true }).expect(201)).body.id;
  }
  ids.l1 = (await post('/api/lines', { code: '0.783', description: null, active: true }).expect(201)).body.id;
  ids.b1 = (await post('/api/buses', { fleetNumber: '2201', plate: 'ABC1D23', active: true }).expect(201)).body.id;
  ids.b2 = (await post('/api/buses', { fleetNumber: '2202', plate: 'ABC1D24', active: true }).expect(201)).body.id;
  return ids;
}
const mk = (id: string, date: string, start: string, end: string, x: Partial<Entry>): Entry => ({
  id, date, serviceId: null, lineId: null, lineCode: '', lineDescription: null, busId: null, busFleet: '', busPlate: '',
  startTime: start, endTime: end, shiftName: 'Manhã', driverId: null, driverName: '', conductorId: null, conductorName: '', ...x,
});

describe('API', () => {
  beforeEach(async () => { await setup(); });
  afterEach(async () => { await db.close(); });

  it('exige autenticação e cabeçalho anti-CSRF', async () => {
    const app = createApp({ db });
    await request(app).get('/api/catalog').expect(401);
    await request(app).get('/api/weekend/2026-10-17').expect(401);
    await request(app).post('/api/auth/login').send({ username: 'a', password: 'b' }).expect(403);
    await request(app).post('/api/auth/login').set(H).send({ username: 'a', password: 'b' }).expect(401);
  });

  it('modo demonstração usa banco separado', async () => {
    await seedBasic();
    const real = (await agent.get('/api/catalog')).body;
    expect(real.people).toHaveLength(4);
    await post('/api/auth/mode', { mode: 'demo' }).expect(200);
    const demo = (await agent.get('/api/catalog')).body;
    expect(demo.settings.companyName).toMatch(/DEMONSTRAÇÃO/);
    expect(demo.people.every((p: { name: string }) => p.name.includes('(fictício)'))).toBe(true);
    await post('/api/auth/mode', { mode: 'real' }).expect(200);
    expect((await agent.get('/api/catalog')).body.people).toHaveLength(4);
  });

  it('valida serviço-modelo: ônibus não pode ter horários sobrepostos', async () => {
    const ids = await seedBasic();
    await post('/api/services', { weekday: 6, lineId: ids.l1, busId: ids.b1, startTime: '05:00', endTime: '11:00', shiftName: 'Manhã', active: true }).expect(201);
    await post('/api/services', { weekday: 6, lineId: ids.l1, busId: ids.b1, startTime: '11:00', endTime: '17:00', shiftName: 'Tarde', active: true }).expect(201);
    const r = await post('/api/services', { weekday: 6, lineId: ids.l1, busId: ids.b1, startTime: '10:00', endTime: '12:00', shiftName: 'Manhã', active: true });
    expect(r.status).toBe(409);
    await post('/api/services', { weekday: 0, lineId: ids.l1, busId: ids.b1, startTime: '10:00', endTime: '12:00', shiftName: 'Manhã', active: true }).expect(201);
  });

  it('push: chave, assinatura e cada aviso enviado uma vez só', async () => {
    const k = (await agent.get('/api/push/key').expect(200)).body.publicKey as string;
    expect(k.length).toBeGreaterThan(40);
    expect((await agent.get('/api/push/key').expect(200)).body.publicKey).toBe(k);
    await post('/api/push/subscribe', { endpoint: 'https://127.0.0.1:1/push/abc', keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } }).expect(200);
    const first = await sendPendingPush(db);
    expect(first.notices).toBeGreaterThan(0);
    const again = await sendPendingPush(db);
    expect(again.notices).toBe(0);
  });

  it('notificações: fim de semana sem escala, rascunho com vagas e faltas próximas', async () => {
    const ids = await seedBasic();
    const today = '2026-10-15'; // quinta-feira
    let n = (await agent.get(`/api/notifications?today=${today}`).expect(200)).body as { id: string; level: string; title: string }[];
    expect(n.find((x) => x.id === 'fds-sem-2026-10-17')?.level).toBe('err');
    expect(n.some((x) => x.id === 'sem-sem-2026-10-19')).toBe(true);
    await post('/api/services', { weekday: 6, lineId: ids.l1, busId: ids.b1, startTime: '05:00', endTime: '11:00', shiftName: 'Manhã', active: true }).expect(201);
    const g = (await post('/api/schedules/generate', { saturday: '2026-10-17', seed: 1 }).expect(200)).body;
    g.entries[0].conductorId = null; g.entries[0].conductorName = '';
    await post('/api/schedules', { saturday: '2026-10-17', entries: g.entries }).expect(201);
    await post('/api/occurrences', { personId: ids.m1, kind: 'ausencia', dateFrom: '2026-10-16', note: 'atestado' }).expect(201);
    n = (await agent.get(`/api/notifications?today=${today}`).expect(200)).body;
    expect(n.some((x) => x.id === 'fds-sem-2026-10-17')).toBe(false);
    expect(n.some((x) => x.id === 'fds-rasc-2026-10-17')).toBe(true);
    expect(n.find((x) => x.id.startsWith('fds-vagas-2026-10-17'))?.title).toMatch(/^1 vaga/);
    expect(n.find((x) => x.title === 'Ausência: MOTORISTA UM' || x.title === 'Ausência: Motorista Um')).toBeTruthy();
    expect(n[0].level).toBe('err');
  });

  it('gera proposta, salva rascunho, confirma e bloqueia o sábado seguinte', async () => {
    const ids = await seedBasic();
    await post('/api/services', { weekday: 6, lineId: ids.l1, busId: ids.b1, startTime: '05:00', endTime: '11:00', shiftName: 'Manhã', active: true }).expect(201);
    const g = (await post('/api/schedules/generate', { saturday: '2026-10-17', seed: 1 }).expect(200)).body;
    expect(g.unfilled).toEqual([]);
    expect(g.issues.some((i: { code: string }) => i.code === 'NO_HISTORY_SAT')).toBe(true);
    const s = (await post('/api/schedules', { saturday: '2026-10-17', entries: g.entries }).expect(201)).body;
    expect(s.status).toBe('rascunho');
    // não substitui silenciosamente: segundo POST para o mesmo fim de semana é recusado
    await post('/api/schedules', { saturday: '2026-10-17', entries: g.entries }).expect(409);
    const c = (await post(`/api/schedules/${s.id}/confirm`, { version: s.version }).expect(200)).body.schedule;
    expect(c.status).toBe('confirmada');
    // sábado seguinte: as pessoas usadas não podem ser sorteadas
    const g2 = (await post('/api/schedules/generate', { saturday: '2026-10-24', seed: 2 }).expect(200)).body;
    expect(g2.entries[0].driverId).not.toBe(g.entries[0].driverId);
    expect(g2.entries[0].conductorId).not.toBe(g.entries[0].conductorId);
    expect(g2.issues.some((i: { code: string }) => i.code === 'NO_HISTORY_SAT')).toBe(false);
    // forçar a mesma pessoa é rejeitado no backend
    const bad = { ...g2.entries[0], driverId: g.entries[0].driverId };
    const r = await post('/api/schedules', { saturday: '2026-10-24', entries: [bad] });
    expect(r.status).toBe(422);
    expect(r.body.details.issues.map((i: { code: string }) => i.code)).toContain('WEEKLY_PREV');
  });

  it('rascunho incompleto pode ser salvo mas não confirmado', async () => {
    const ids = await seedBasic();
    const e = mk('x1', '2026-10-17', '06:00', '12:00', { lineId: ids.l1, busId: ids.b1, driverId: ids.m1 });
    const s = (await post('/api/schedules', { saturday: '2026-10-17', entries: [e] }).expect(201)).body;
    const r = await post(`/api/schedules/${s.id}/confirm`, { version: s.version });
    expect(r.status).toBe(422);
    expect(r.body.details.issues.some((i: { code: string }) => i.code === 'UNFILLED')).toBe(true);
  });

  it('rascunhos e escalas canceladas não contam para a restrição semanal', async () => {
    const ids = await seedBasic();
    const e = (id: string, date: string) => mk(id, date, '06:00', '12:00', { lineId: ids.l1, busId: ids.b1, driverId: ids.m1, conductorId: ids.c1 });
    const draft = (await post('/api/schedules', { saturday: '2026-10-10', entries: [e('a', '2026-10-10')] }).expect(201)).body;
    await post('/api/schedules', { saturday: '2026-10-17', entries: [e('b', '2026-10-17')] }).expect(201);
    const conf = (await post(`/api/schedules/${draft.id}/confirm`, { version: draft.version }).expect(200)).body.schedule;
    await post(`/api/schedules/${conf.id}/cancel`, { version: conf.version, reason: 'teste' }).expect(200);
    const w = (await agent.get('/api/weekend/2026-10-17')).body;
    expect(w.issues.filter((i: { severity: string }) => i.severity === 'error')).toEqual([]);
    expect(w.issues.some((i: { code: string }) => i.code === 'NO_HISTORY_SAT')).toBe(true);
  });

  it('edição de escala antiga em conflito com a seguinte já confirmada é bloqueada', async () => {
    const ids = await seedBasic();
    const e = (id: string, date: string, d: number, c: number) => mk(id, date, '06:00', '12:00', { lineId: ids.l1, busId: ids.b1, driverId: d, conductorId: c });
    const old = (await post('/api/schedules', { saturday: '2026-10-03', entries: [e('o1', '2026-10-03', ids.m1, ids.c1)] }).expect(201)).body;
    const oldC = (await post(`/api/schedules/${old.id}/confirm`, { version: old.version }).expect(200)).body.schedule;
    const nxt = (await post('/api/schedules', { saturday: '2026-10-10', entries: [e('n1', '2026-10-10', ids.m2, ids.c2)] }).expect(201)).body;
    await post(`/api/schedules/${nxt.id}/confirm`, { version: nxt.version }).expect(200);
    // editar a antiga colocando m2 (que já está no sábado seguinte confirmado)
    const noReason = await put(`/api/schedules/${oldC.id}`, { version: oldC.version, entries: [e('o1', '2026-10-03', ids.m2, ids.c1)] });
    expect(noReason.status).toBe(400); // confirmada exige motivo
    const r = await put(`/api/schedules/${oldC.id}`, { version: oldC.version, reason: 'troca', entries: [e('o1', '2026-10-03', ids.m2, ids.c1)] });
    expect(r.status).toBe(422);
    expect(r.body.details.issues.map((i: { code: string }) => i.code)).toContain('WEEKLY_NEXT');
    // nada mudou
    expect((await agent.get(`/api/schedules/${oldC.id}`)).body.entries[0].driverId).toBe(ids.m1);
  });

  it('troca atômica entre duas vagas sem conflito temporário e com registro de alteração', async () => {
    const ids = await seedBasic();
    // m1 no sábado, m2 no domingo; ambas pessoas trabalharam sábados/domingos anteriores de forma que
    // trocar só uma vaga por vez criaria pessoa duplicada no mesmo horário.
    const entries = [
      mk('a', '2026-10-17', '06:00', '12:00', { lineId: ids.l1, busId: ids.b1, driverId: ids.m1, conductorId: ids.c1 }),
      mk('b', '2026-10-17', '07:00', '13:00', { lineId: ids.l1, busId: ids.b2, driverId: ids.m2, conductorId: ids.c2 }),
    ];
    const s = (await post('/api/schedules', { saturday: '2026-10-17', entries }).expect(201)).body;
    const c = (await post(`/api/schedules/${s.id}/confirm`, { version: s.version }).expect(200)).body.schedule;
    const sw = await post(`/api/schedules/${c.id}/swap`, { a: 'a', b: 'b', field: 'driver', version: c.version, reason: 'pedido dos motoristas' });
    expect(sw.status).toBe(200);
    const after = sw.body;
    expect(after.entries.find((e: Entry) => e.id === 'a').driverId).toBe(ids.m2);
    expect(after.entries.find((e: Entry) => e.id === 'b').driverId).toBe(ids.m1);
    expect(after.entries.find((e: Entry) => e.id === 'a').driverName).toBe('Motorista Dois');
    const audit = (await agent.get(`/api/schedules/${c.id}/audit`)).body;
    expect(audit[0].action).toBe('troca de motoristas');
    expect(audit[0].reason).toBe('pedido dos motoristas');
    expect(audit[0].summary).toMatch(/motorista: Motorista Um → Motorista Dois/);
    // troca de ônibus também
    await post(`/api/schedules/${c.id}/swap`, { a: 'a', b: 'b', field: 'bus', version: after.version, reason: 'manutenção' }).expect(200);
    // versão antiga é recusada (outro dispositivo)
    expect((await post(`/api/schedules/${c.id}/swap`, { a: 'a', b: 'b', field: 'bus', version: after.version, reason: 'x' })).status).toBe(409);
  });

  it('preserva dados do histórico após alteração de cadastro e impede exclusão de pessoa usada', async () => {
    const ids = await seedBasic();
    const s = (await post('/api/schedules', { saturday: '2026-10-17', entries: [mk('a', '2026-10-17', '06:00', '12:00', { lineId: ids.l1, busId: ids.b1, driverId: ids.m1, conductorId: ids.c1 })] }).expect(201)).body;
    await post(`/api/schedules/${s.id}/confirm`, { version: s.version }).expect(200);
    await put(`/api/people/${ids.m1}`, { name: 'Nome Novo', role: 'motorista', shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: false }).expect(200);
    await put(`/api/lines/${ids.l1}`, { code: '9.999', description: null, active: true }).expect(200);
    const again = (await agent.get(`/api/schedules/${s.id}`)).body;
    expect(again.entries[0].driverName).toBe('Motorista Um');
    expect(again.entries[0].lineCode).toBe('0.783');
    expect((await agent.delete(`/api/people/${ids.m1}`).set(H)).status).toBe(409);
    expect((await agent.delete(`/api/people/${ids.m2}`).set(H)).status).toBe(200);
    // a escala antiga continua editável mesmo com a pessoa agora inativa (atribuição inalterada)
    const w = (await agent.get('/api/weekend/2026-10-17')).body;
    expect(w.issues.filter((i: { severity: string }) => i.severity === 'error')).toEqual([]);
  });

  it('valida backup antes de importar e exige confirmação', async () => {
    await seedBasic();
    const backup = (await agent.get('/api/backup/export').expect(200)).body;
    expect(backup.tables.people).toHaveLength(4);
    expect(JSON.stringify(backup)).not.toMatch(/password|token/);
    expect((await post('/api/backup/validate', backup)).body.ok).toBe(true);
    const broken = structuredClone(backup);
    broken.tables.people[0].role = 'piloto';
    const v = (await post('/api/backup/validate', broken)).body;
    expect(v.ok).toBe(false);
    expect(v.errors[0]).toMatch(/people\[0\]/);
    expect((await post('/api/backup/import', { data: backup })).status).toBe(400);
    expect((await post('/api/backup/import', { data: broken, confirm: 'SUBSTITUIR' })).status).toBe(400);
    await agent.delete(`/api/people/${backup.tables.people[0].id}`).set(H).expect(200);
    expect((await agent.get('/api/catalog')).body.people).toHaveLength(3);
    await post('/api/backup/import', { data: backup, confirm: 'SUBSTITUIR' }).expect(200);
    expect((await agent.get('/api/catalog')).body.people).toHaveLength(4);
  });

  it('aceita serviço e escala sem carro definido (aviso, não bloqueio) e placa vazia', async () => {
    const ids = await seedBasic();
    await post('/api/buses', { fleetNumber: '541664', plate: '', active: true }).expect(201);
    await post('/api/services', { weekday: 0, lineId: ids.l1, busId: null, startTime: '11:15', endTime: '18:45', shiftName: 'Tarde', active: true }).expect(201);
    const g = (await post('/api/schedules/generate', { saturday: '2026-10-17', seed: 1 }).expect(200)).body;
    expect(g.entries[0].busId).toBeNull();
    expect(g.issues.find((i: { code: string }) => i.code === 'NO_BUS').severity).toBe('warning');
    const s = (await post('/api/schedules', { saturday: '2026-10-17', entries: g.entries }).expect(201)).body;
    await post(`/api/schedules/${s.id}/confirm`, { version: s.version }).expect(200);
  });

  it('administrador apaga uma escala ou todo o histórico, com cópia de segurança', async () => {
    const ids = await seedBasic();
    const mkS = async (sat: string) => (await post('/api/schedules', { saturday: sat, entries: [mk(`x${sat}`, sat, '06:00', '12:00', { lineId: ids.l1, busId: ids.b1, driverId: ids.m1, conductorId: ids.c1 })] }).expect(201)).body;
    const a = await mkS('2026-10-03'); await mkS('2026-10-17'); await mkS('2026-10-31');
    await agent.delete(`/api/schedules/${a.id}`).set(H).expect(200);
    expect((await agent.get('/api/schedules')).body).toHaveLength(2);
    await post('/api/schedules/purge', { confirm: 'apagar' }).expect(400);
    expect((await post('/api/schedules/purge', { confirm: 'APAGAR' }).expect(200)).body.deleted).toBe(2);
    expect((await agent.get('/api/schedules')).body).toHaveLength(0);
    expect((await agent.get('/api/catalog')).body.people).toHaveLength(4);
    const snaps = await db.tx('real', (q) => q('SELECT reason FROM backup_snapshots'));
    expect(snaps).toHaveLength(2);
  });

  it('rejeita datas que não são sábado', async () => {
    expect((await agent.get('/api/weekend/2026-10-18')).status).toBe(400);
    expect((await post('/api/schedules/generate', { saturday: '2026-10-19' })).status).toBe(400);
  });
});

describe('dados reais importados da escala em papel', () => {
  it('cadastra pessoas, linhas, carros, serviços e a escala confirmada de 11/10/2026 sem violar regras', async () => {
    const d = await openDatabase();
    const opts = { db: d, secureCookies: false, seedRealData: true, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    await prepareDatabase(opts); // idempotente: não duplica
    await alternationOn(d);
    const a = request.agent(createApp(opts));
    await a.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    const cat = (await a.get('/api/catalog')).body;
    expect(cat.lines.map((l: { code: string }) => l.code).sort()).toEqual(['0.782', '0.783', '141.1', '141.2', '141.5', '141.6', '141.7', '141.8', '141.9', '782.1', '783.1', '783.2', '783.3']);
    expect(cat.services.filter((s: { weekday: number }) => s.weekday === 0)).toHaveLength(54);
    expect(cat.services.filter((s: { weekday: number }) => s.weekday === 6)).toHaveLength(58);
    expect(cat.services.filter((s: { busId: number | null }) => s.busId == null)).toHaveLength(3);
    expect(cat.buses.map((b: { fleetNumber: string }) => b.fleetNumber)).toEqual(expect.arrayContaining(['541800', '541711', '541583', '541613', '541591', '541621']));
    expect(cat.settings.maxServicesPerDay).toBe(2);
    const lauro = cat.people.filter((p: { name: string }) => p.name === 'LAURO NETO');
    expect(lauro).toHaveLength(1);
    expect(lauro[0]).toMatchObject({ role: 'motorista', availStart: '05:00', availEnd: '00:00', shiftName: 'Manhã e Tarde' });
    const byShift = (s: string) => cat.people.find((p: { shiftName: string }) => p.shiftName === s);
    expect(byShift('Manhã')).toMatchObject({ availStart: '05:00', availEnd: '18:00' });
    expect(byShift('Tarde')).toMatchObject({ availStart: '10:00', availEnd: '00:00' });
    const w = (await a.get('/api/weekend/2026-10-10')).body;
    expect(w.schedule.status).toBe('confirmada');
    expect(w.schedule.entries.filter((e: Entry) => e.date === '2026-10-11')).toHaveLength(54);
    expect(w.schedule.entries.filter((e: Entry) => e.date === '2026-10-10')).toHaveLength(58);
    // única divergência da escala em papel: MARCOS FRANCISCO 05:50–13:15 e 13:12–20:20 (3 min)
    // vem da versão salva, então aparece como aviso e não impede editar o resto da escala
    expect(w.issues.filter((i: { severity: string }) => i.severity === 'error')).toEqual([]);
    const ov = w.issues.filter((i: { code: string }) => i.code === 'PERSON_OVERLAP');
    expect(ov.length).toBeGreaterThan(0);
    expect(ov.every((i: { message: string; severity: string }) => i.message.includes('MARCOS FRANCISCO') && i.severity === 'warning')).toBe(true);
    // domingo seguinte: quem trabalhou em 11/10 fica bloqueado
    const g = (await a.post('/api/schedules/generate').set(H).send({ saturday: '2026-10-17', seed: 1 })).body;
    const worked = new Set(w.schedule.entries.filter((e: Entry) => e.date === '2026-10-11').flatMap((e: Entry) => [e.driverId, e.conductorId]));
    expect(g.entries.filter((e: Entry) => e.date === '2026-10-18').some((e: Entry) => worked.has(e.driverId) || worked.has(e.conductorId))).toBe(false);
    await d.close();
  }, 30000);
});

describe('usuários e acessos', () => {
  it('sem usuários, cria admin/admin com aviso; troca de senha remove o aviso', async () => {
    const d = await openDatabase();
    const opts = { db: d, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: '' } };
    await prepareDatabase(opts);
    const a = request.agent(createApp(opts));
    const login = (await a.post('/api/auth/login').set(H).send({ username: 'admin', password: 'admin' }).expect(200)).body;
    expect(login).toMatchObject({ isAdmin: true, mustChange: true });
    await a.post('/api/auth/password').set(H).send({ current: 'admin', next: 'admin' }).expect(400);
    await a.post('/api/auth/password').set(H).send({ current: 'admin', next: 'nova-senha' }).expect(200);
    expect((await a.get('/api/auth/me')).body.mustChange).toBe(false);
    await prepareDatabase(opts); // não recria nem redefine o admin
    await request(createApp(opts)).post('/api/auth/login').set(H).send({ username: 'admin', password: 'admin' }).expect(401);
    await d.close();
  });

  it('administrador cria, redefine senha, muda tipo e exclui acessos; operador não gerencia', async () => {
    await setup();
    const app = createApp({ db });
    await post('/api/users', { username: 'maria', password: '123', isAdmin: false }).expect(400);
    await post('/api/users', { username: 'maria silva', password: '123456', isAdmin: false }).expect(400);
    const { id } = (await post('/api/users', { username: 'maria', password: '123456', isAdmin: false }).expect(201)).body;
    await post('/api/users', { username: 'MARIA', password: '123456', isAdmin: false }).expect(409);
    const list = (await agent.get('/api/users').expect(200)).body;
    expect(list.map((u: { username: string }) => u.username)).toEqual(['admin', 'maria']);

    const op = request.agent(app);
    const r = (await op.post('/api/auth/login').set(H).send({ username: 'maria', password: '123456' }).expect(200)).body;
    expect(r.isAdmin).toBe(false);
    await op.get('/api/catalog').expect(200);
    await op.get('/api/users').expect(403);
    await op.post('/api/users').set(H).send({ username: 'x', password: '123456', isAdmin: true }).expect(403);

    await post(`/api/users/${id}/password`, { password: 'outra-senha' }).expect(200);
    await op.get('/api/catalog').expect(401); // sessão encerrada
    await request(app).post('/api/auth/login').set(H).send({ username: 'maria', password: 'outra-senha' }).expect(200);

    await put(`/api/users/${id}`, { isAdmin: true }).expect(200);
    const me = list.find((u: { username: string }) => u.username === 'admin');
    await put(`/api/users/${me.id}`, { isAdmin: false }).expect(400); // não remove o próprio acesso
    await agent.delete(`/api/users/${me.id}`).set(H).expect(400); // não exclui a si mesmo
    await agent.delete(`/api/users/${id}`).set(H).expect(200);
    expect((await agent.get('/api/users')).body).toHaveLength(1);
    await db.close();
  });
});

describe('app dos funcionários', () => {
  it('cadastro por telefone reconhece o nome, vincula a pessoa e mostra só escalas confirmadas', async () => {
    const d = await openDatabase();
    const opts = { db: d, secureCookies: false, seedRealData: true, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    const app = createApp(opts);
    const f = request.agent(app);
    // nome com acento/grafia diferente da escala em papel ("HENRRIQUE GRECCO")
    const r = (await f.post('/api/func/register').set(H).send({ phone: '(61) 98888-1111', name: 'Henrique Grecco', password: 'minha-senha' }).expect(201)).body;
    expect(r.person).toMatchObject({ name: 'HENRRIQUE GRECCO', role: 'motorista' });
    const me = (await f.get('/api/func/me').expect(200)).body;
    expect(me.phone).toBe('5561988881111');
    // telefone gravado no cadastro da pessoa
    const adm = request.agent(app);
    await adm.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    const person = (await adm.get('/api/catalog')).body.people.find((p: { id: number }) => p.id === r.person.id);
    expect(person.whatsapp).toBe('5561988881111');
    // escalas: só confirmadas; a de 10/10 inclui o funcionário
    const list = (await f.get('/api/func/schedules').expect(200)).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ saturday: '2026-10-10', mine: 2 });
    const det = (await f.get(`/api/func/schedules/${list[0].id}`).expect(200)).body;
    expect(det.entries).toHaveLength(112);
    // rascunho não aparece
    const g = (await adm.post('/api/schedules/generate').set(H).send({ saturday: '2026-10-17', seed: 1 })).body;
    const draft = (await adm.post('/api/schedules').set(H).send({ saturday: '2026-10-17', entries: g.entries }).expect(201)).body;
    expect((await f.get('/api/func/schedules')).body).toHaveLength(1);
    await f.get(`/api/func/schedules/${draft.id}`).expect(404);
    // sessão de funcionário não acessa o painel administrativo
    await f.get('/api/catalog').expect(401);
    // mesmo telefone não cadastra de novo; a mesma pessoa não é vinculada duas vezes
    await request(app).post('/api/func/register').set(H).send({ phone: '61988881111', name: 'Outra Pessoa', password: '123456' }).expect(409);
    const dup = (await request(app).post('/api/func/register').set(H).send({ phone: '61977772222', name: 'Henrique Grecco', password: '123456' }).expect(201)).body;
    expect(dup.person).toBeNull();
    // login por telefone em qualquer formato
    await request(app).post('/api/func/login').set(H).send({ phone: '+55 61 98888-1111', password: 'errada' }).expect(401);
    await request(app).post('/api/func/login').set(H).send({ phone: '61 98888-1111', password: 'minha-senha' }).expect(200);
    // admin vê, desvincula e exclui
    const emps = (await adm.get('/api/employees').expect(200)).body;
    expect(emps).toHaveLength(2);
    await adm.put(`/api/employees/${emps.find((e: { personId: number | null }) => e.personId).id}`).set(H).send({ personId: null }).expect(200);
    await adm.delete(`/api/employees/${emps[0].id}`).set(H).expect(200);
    await d.close();
  }, 30000);

  it('nome ambíguo pede para escolher entre as opções', async () => {
    const d = await openDatabase();
    const opts = { db: d, secureCookies: false, seedRealData: true, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    const app = createApp(opts);
    const r1 = (await request(app).post('/api/func/register').set(H).send({ phone: '61966665555', name: 'Paulo Henrique Oliveira', password: '123456' }).expect(200)).body;
    expect(r1.choose.map((c: { name: string }) => c.name)).toEqual(expect.arrayContaining(['PAULO HENRRIQUE', 'PAULO OLIVEIRA']));
    const pick = r1.choose.find((c: { name: string }) => c.name === 'PAULO OLIVEIRA');
    const r2 = (await request(app).post('/api/func/register').set(H).send({ phone: '61966665555', name: 'Paulo Henrique Oliveira', password: '123456', personId: pick.id }).expect(201)).body;
    expect(r2.person.name).toBe('PAULO OLIVEIRA');
    await d.close();
  }, 30000);
});

describe('escalas importadas (foto/PDF/planilha)', () => {
  it('admin cria, cola a tabela, liga nomes ao cadastro e publica; funcionário vê com o arquivo original', async () => {
    const d = await openDatabase();
    const opts = { db: d, secureCookies: false, seedRealData: true, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    const app = createApp(opts);
    const adm = request.agent(app);
    await adm.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    const s = (await adm.post('/api/extras').set(H).send({ title: 'ESCALA DE ELEIÇÃO', date: '2026-10-25' }).expect(201)).body;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    const withFile = (await adm.post(`/api/extras/${s.id}/files`).set(H).send({ name: 'escala.png', mime: 'image/png', data: png.toString('base64') }).expect(201)).body;
    expect(withFile.files).toHaveLength(1);
    await adm.post(`/api/extras/${s.id}/files`).set(H).send({ name: 'x.exe', mime: 'application/x-msdownload', data: 'AAAA' }).expect(400);
    const rows = parseTable('SEQ\tCARRO\tHORA\tLINHA\tREND\tJORNADA\tMOTORISTA\tCOBRADOR\n8\t541729\t5:00\t783.2\t11:45\t\tHENRIQUE GRECCO\tFULANO INEXISTENTE\n');
    expect(rows[0]).toMatchObject({ seq: '8', bus: '541729', start: '05:00', line: '783.2', end: '11:45', driverName: 'HENRIQUE GRECCO', conductorName: 'FULANO INEXISTENTE' });
    const saved = (await adm.put(`/api/extras/${s.id}`).set(H).send({ title: 'ESCALA DE ELEIÇÃO', date: '2026-10-25', notes: null, rows }).expect(200)).body;
    expect(saved.rows[0].driverId).not.toBeNull(); // "HENRRIQUE GRECCO" no cadastro
    expect(saved.rows[0].conductorId).toBeNull();
    expect(saved.created).toEqual([]);
    // cadastro automático dos nomes que não existem (2+ palavras, nada parecido no cadastro)
    const auto = (await adm.put(`/api/extras/${s.id}`).set(H).send({ title: 'ESCALA DE ELEIÇÃO', date: '2026-10-25', notes: null, createMissing: true,
      rows: [...rows, { ...rows[0], seq: '9', driverName: 'HENRIQUE GRECCO', conductorName: 'fulano  inexistente' }, { ...rows[0], seq: '10', driverName: 'BELTRANO NOVO', conductorName: 'ANA' }] }).expect(200)).body;
    expect(auto.created.map((c: { name: string; role: string; shiftName: string }) => [c.name, c.role, c.shiftName]))
      .toEqual([['FULANO INEXISTENTE', 'cobrador', 'Manhã'], ['BELTRANO NOVO', 'motorista', 'Manhã']]);
    expect(auto.rows[0].conductorId).toBe(auto.rows[1].conductorId); // mesmo nome nas duas linhas = mesma pessoa
    expect(auto.rows[2].conductorId).toBeNull(); // "ANA": uma palavra só, não cria
    const cat = (await adm.get('/api/catalog')).body;
    expect(cat.people.find((p: { name: string }) => p.name === 'FULANO INEXISTENTE')).toMatchObject({ role: 'cobrador', availStart: '05:00', availEnd: '18:00' });
    await adm.put(`/api/extras/${s.id}`).set(H).send({ title: 'ESCALA DE ELEIÇÃO', date: '2026-10-25', notes: null, rows }).expect(200);
    // funcionário: rascunho não aparece
    const f = request.agent(app);
    await f.post('/api/func/register').set(H).send({ phone: '61988881111', name: 'Henrique Grecco', password: 'minha-senha' }).expect(201);
    expect((await f.get('/api/func/schedules')).body.some((x: { kind: string }) => x.kind === 'avulsa')).toBe(false);
    await f.get(`/api/func/extras/${s.id}`).expect(404);
    await f.get(`/api/func/files/${withFile.files[0].id}`).expect(404);
    await adm.post(`/api/extras/${s.id}/status`).set(H).send({ status: 'publicada' }).expect(200);
    // publicada sem linhas e sem arquivo não aparece para a equipe
    const vazia = (await adm.post('/api/extras').set(H).send({ title: 'VAZIA', date: '2026-10-26' }).expect(201)).body;
    await adm.post(`/api/extras/${vazia.id}/files`).set(H).send({ name: 'a.png', mime: 'image/png', data: png.toString('base64') }).expect(201);
    const vz = (await adm.post(`/api/extras/${vazia.id}/status`).set(H).send({ status: 'publicada' }).expect(200)).body;
    await adm.delete(`/api/extras/files/${vz.files[0].id}`).set(H).expect(200);
    const list = (await f.get('/api/func/schedules').expect(200)).body;
    expect(list[0]).toMatchObject({ kind: 'avulsa', title: 'ESCALA DE ELEIÇÃO', date: '2026-10-25', mine: 1, minutes: 405 }); // 05:00–11:45
    expect(list.find((x: { kind: string }) => x.kind === 'fds').minutes).toBeGreaterThan(0);
    const det = (await f.get(`/api/func/extras/${s.id}`).expect(200)).body;
    expect(det.rows).toHaveLength(1);
    const img = await f.get(`/api/func/files/${withFile.files[0].id}`).expect(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(Buffer.compare(img.body as Buffer, png)).toBe(0);
    // sem chave de IA, a leitura automática avisa
    if (!process.env.ANTHROPIC_API_KEY) await adm.post(`/api/extras/files/${withFile.files[0].id}/read`).set(H).expect(400);
    await d.close();
  }, 30000);
});

describe('escala semanal', () => {
  it('copia serviços, gera, salva, confirma, horas, app da equipe e backup', async () => {
    const d = await openDatabase();
    const opts = { db: d, secureCookies: false, seedRealData: true, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    const app = createApp(opts);
    const adm = request.agent(app);
    await adm.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    // configurações: regime 5x2 e turnos
    const cat0 = (await adm.get('/api/catalog')).body;
    expect(cat0.settings.regime).toBe('6x1');
    await adm.put('/api/settings').set(H).send({ ...cat0.settings, regime: '5x2', dailyHours: 6, shifts: [{ name: 'Manhã', start: '05:00', end: '14:00' }, { name: 'Tarde', start: '12:00', end: '00:00' }] }).expect(200);
    expect((await adm.get('/api/catalog')).body.settings).toMatchObject({ regime: '5x2', shifts: [{ name: 'Manhã' }, { name: 'Tarde' }] });
    const copied = (await adm.post('/api/services/copy').set(H).send({ from: 6, to: 8 }).expect(200)).body.copied;
    expect(copied).toBeGreaterThan(10);
    // pessoa com folga fixa e quinzena
    const cat = (await adm.get('/api/catalog')).body;
    const svcs = cat.services.filter((s: { weekday: number }) => s.weekday === 8);
    const p = cat.people.find((x: { role: string }) => x.role === 'motorista');
    await adm.put(`/api/people/${p.id}`).set(H).send({ ...p, daysOff: [3], quinzena: true, prefAmServiceId: svcs[0].id, prefPmServiceId: svcs[svcs.length - 1].id }).expect(200);
    const MON = '2026-12-07';
    await adm.post('/api/week/generate').set(H).send({ monday: '2026-12-08' }).expect(400); // não é segunda
    const g = (await adm.post('/api/week/generate').set(H).send({ monday: MON, seed: 7 }).expect(200)).body;
    expect(g.entries.length).toBe(copied * 5);
    expect(g.issues.filter((i: { severity: string }) => i.severity === 'error')).toEqual([]);
    const mineQ = g.entries.filter((e: { driverId: number }) => e.driverId === p.id);
    expect(mineQ.some((e: { date: string }) => e.date === '2026-12-09')).toBe(false); // folga fixa na quarta
    expect(mineQ.length).toBe(8); // quinzena: 2 serviços x 4 dias
    const saved = (await adm.post('/api/week').set(H).send({ monday: MON, entries: g.entries }).expect(201)).body;
    await adm.post('/api/week').set(H).send({ monday: MON, entries: g.entries }).expect(409);
    // edição com nome digitado (liga ao cadastro)
    const e0 = { ...saved.entries[0], driverId: null, driverName: cat.people.find((x: { id: number }) => x.id === saved.entries[0].driverId).name.toLowerCase() };
    const upd = (await adm.put(`/api/week/${saved.id}`).set(H).send({ version: saved.version, entries: [e0, ...saved.entries.slice(1)] }).expect(200)).body;
    expect(upd.entries.find((e: { id: string }) => e.id === e0.id).driverId).toBe(saved.entries[0].driverId);
    await adm.put(`/api/week/${saved.id}`).set(H).send({ version: saved.version, entries: saved.entries }).expect(409); // versão antiga
    await adm.post(`/api/week/${saved.id}/confirm`).set(H).expect(200);
    const hours = (await adm.get(`/api/hours?from=${MON}&to=2026-12-13`).expect(200)).body;
    expect(hours.hours.length).toBeGreaterThan(20);
    expect(hours.hours.find((h: { personId: number }) => h.personId === p.id)).toMatchObject({ days: 4, services: 8 });
    // app da equipe enxerga a semana confirmada
    const f = request.agent(app);
    await f.post('/api/func/register').set(H).send({ phone: '61988887777', name: p.name, password: 'minha-senha' }).expect(201);
    const list = (await f.get('/api/func/schedules').expect(200)).body;
    const wk = list.find((x: { kind: string }) => x.kind === 'semana');
    expect(wk).toMatchObject({ monday: MON, mine: 8 });
    expect((await f.get(`/api/func/week/${wk.id}`).expect(200)).body.entries.length).toBe(copied * 5);
    // assistente sem chave e rotina sem segredo
    if (!process.env.OPENAI_API_KEY) await adm.post('/api/assistant').set(H).send({ monday: MON, message: 'monte a escala' }).expect(400);
    await request(app).get('/api/cron/weekly').expect(401);
    // backup inclui a semana e volta igual
    const bk = (await adm.get('/api/backup/export').expect(200)).body;
    expect(bk.tables.week_entries.length).toBe(copied * 5);
    const imp = await adm.post('/api/backup/import').set(H).send({ confirm: 'SUBSTITUIR', data: bk });
    if (imp.status !== 200) console.log(JSON.stringify(imp.body).slice(0, 1500));
    expect(imp.status).toBe(200);
    expect((await adm.get(`/api/week/${MON}`).expect(200)).body.schedule.entries.length).toBe(copied * 5);
    await d.close();
  }, 60000);
});

describe('repetição da escala e faltas/sobras (alternância desligada)', () => {
  beforeEach(async () => {
    await setup();
    await db.tx('real', (q) => q("UPDATE settings SET value = 'false' WHERE key = 'weekendAlternation'"));
  });
  afterEach(async () => { await db.close(); });

  it('fim de semana repete o anterior; ausência e sobra mudam só a pessoa afetada', async () => {
    const ids: Record<string, number> = {};
    for (const k of ['m1', 'm2', 'm3', 'c1', 'c2', 'c3']) {
      ids[k] = (await post('/api/people', { name: `Pessoa ${k}`, role: k[0] === 'm' ? 'motorista' : 'cobrador', shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: true }).expect(201)).body.id;
    }
    const l = (await post('/api/lines', { code: '0.783', description: null, active: true }).expect(201)).body.id;
    const b = [];
    for (const f of ['1', '2', '3']) b.push((await post('/api/buses', { fleetNumber: f, plate: '', active: true }).expect(201)).body.id);
    await post('/api/services', { weekday: 6, lineId: l, busId: b[0], startTime: '05:00', endTime: '11:00', shiftName: 'Manhã', active: true }).expect(201);
    await post('/api/services', { weekday: 6, lineId: l, busId: b[1], startTime: '12:00', endTime: '18:00', shiftName: 'Tarde', active: true }).expect(201);
    await post('/api/services', { weekday: 0, lineId: l, busId: b[2], startTime: '06:00', endTime: '12:00', shiftName: 'Manhã', active: true }).expect(201);
    await agent.put('/api/settings').set(H).send({ companyName: 'X', maxServicesPerDay: 2, allowBothDays: false, allowOutsideShift: true }).expect(200);

    const g1 = (await post('/api/schedules/generate', { saturday: '2026-12-05' }).expect(200)).body;
    expect(g1.unfilled).toEqual([]);
    expect(g1.basedOn).toBeNull();
    await post('/api/schedules', { saturday: '2026-12-05', entries: g1.entries }).expect(201);
    const key = (e: Entry) => `${e.serviceId}|${e.driverId}|${e.conductorId}`;

    // sem mudança: o sábado seguinte é igual (a alternância está desligada)
    const g2 = (await post('/api/schedules/generate', { saturday: '2026-12-12' }).expect(200)).body;
    expect(g2.basedOn).toBe('2026-12-05');
    expect(g2.entries.map(key).sort()).toEqual(g1.entries.map(key).sort());
    expect(g2.changed).toBe(0);

    // sobra: quem trabalha no domingo dobra no sábado e folga no domingo
    const sunday = g1.entries.find((e: Entry) => e.date === '2026-12-06');
    const who = sunday.driverId as number;
    await post('/api/occurrences', { personId: who, kind: 'sobra', dateFrom: '2026-12-13', doubleDate: '2026-12-12' }).expect(201);
    await post('/api/occurrences', { personId: who, kind: 'sobra', dateFrom: '2026-12-13', doubleDate: '2026-12-13' }).expect(400);
    const occ = (await agent.get('/api/occurrences?from=2026-12-07&to=2026-12-13')).body;
    expect(occ).toHaveLength(1);
    expect(occ[0]).toMatchObject({ kind: 'sobra', dateFrom: '2026-12-13', doubleDate: '2026-12-12' });

    const g3 = (await post('/api/schedules/generate', { saturday: '2026-12-12' }).expect(200)).body;
    expect(g3.changed).toBe(1);
    expect(g3.entries.some((e: Entry) => e.date === '2026-12-13' && e.driverId === who)).toBe(false);
    // no sábado ele dobra: assume os dois serviços (mesmo com o dia já preenchido pela repetição)
    expect(g3.entries.filter((e: Entry) => e.date === '2026-12-12' && e.driverId === who)).toHaveLength(2);
    expect(g3.issues.filter((i: { severity: string }) => i.severity === 'error')).toEqual([]);
    // os cobradores continuam iguais (só muda quem a sobra afeta)
    const cob = (es: Entry[]) => es.filter((e) => e.date.endsWith('-12') || e.date.endsWith('-05')).filter((e) => new Date(`${e.date}T12:00:00Z`).getUTCDay() === 6).map((e) => `${e.serviceId}|${e.conductorId}`).sort();
    expect(cob(g3.entries)).toEqual(cob(g1.entries));
    const wk = (await agent.get('/api/weekend/2026-12-12')).body;
    expect(wk.context.occurrences).toHaveLength(1);

    await agent.delete(`/api/occurrences/${occ[0].id}`).set(H).expect(200);
    expect((await agent.get('/api/occurrences?from=2026-12-07&to=2026-12-13')).body).toEqual([]);
  });

  it('lista de linhas do Moovit cria as novas e só preenche descrição vazia', async () => {
    await post('/api/lines', { code: '0.783', description: null, active: true }).expect(201);
    await post('/api/lines', { code: '0.111', description: 'Antiga', active: true }).expect(201);
    const r = (await post('/api/lines/bulk', { lines: [
      { code: '0.783', description: 'Sobradinho II / Rodoviária' },
      { code: '0.111', description: 'Nova' },
      { code: '110.2', description: 'W3 Sul' },
    ] }).expect(200)).body;
    expect(r).toEqual({ created: 1, updated: 1 });
    const all = (await agent.get('/api/catalog')).body.lines as { code: string; description: string | null }[];
    const d = Object.fromEntries(all.map((l) => [l.code, l.description]));
    expect(d).toMatchObject({ '0.783': 'Sobradinho II / Rodoviária', '0.111': 'Antiga', '110.2': 'W3 Sul' });
    expect((await post('/api/lines/bulk', { lines: [{ code: '0.111', description: 'Nova' }], updateDescriptions: true }).expect(200)).body).toEqual({ created: 0, updated: 1 });
  });

  it('semana repete a anterior e ausência registrada tira só a pessoa do dia', async () => {
    const ids: Record<string, number> = {};
    for (const k of ['m1', 'm2', 'm3', 'c1', 'c2', 'c3']) {
      ids[k] = (await post('/api/people', { name: `Pessoa ${k}`, role: k[0] === 'm' ? 'motorista' : 'cobrador', shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: true }).expect(201)).body.id;
    }
    const l = (await post('/api/lines', { code: '0.783', description: null, active: true }).expect(201)).body.id;
    await post('/api/services', { weekday: 8, lineId: l, busId: null, startTime: '05:00', endTime: '11:00', shiftName: 'Manhã', active: true }).expect(201);
    await post('/api/services', { weekday: 8, lineId: l, busId: null, startTime: '12:00', endTime: '18:00', shiftName: 'Tarde', active: true }).expect(201);
    const g1 = (await post('/api/week/generate', { monday: '2026-12-07' }).expect(200)).body;
    await post('/api/week', { monday: '2026-12-07', entries: g1.entries }).expect(201);
    const sig = (es: { date: string; serviceId: number; driverId: number; conductorId: number }[]) => es.map((e) => `${new Date(`${e.date}T12:00:00Z`).getUTCDay()}|${e.serviceId}|${e.driverId}|${e.conductorId}`).sort();
    const g2 = (await post('/api/week/generate', { monday: '2026-12-14' }).expect(200)).body;
    expect(g2.basedOn).toBe('2026-12-07');
    expect(sig(g2.entries)).toEqual(sig(g1.entries));
    const who = g1.entries[0].driverId;
    await post('/api/occurrences', { personId: who, kind: 'ausencia', dateFrom: '2026-12-16', dateTo: '2026-12-16' }).expect(201);
    const g3 = (await post('/api/week/generate', { monday: '2026-12-14' }).expect(200)).body;
    expect(g3.entries.some((e: { date: string; driverId: number }) => e.date === '2026-12-16' && e.driverId === who)).toBe(false);
    const diff = sig(g3.entries).filter((x) => !sig(g1.entries).includes(x));
    expect(diff).toHaveLength(1);
  });
});

describe('sábado sim, sábado não (alternância ligada)', () => {
  beforeEach(async () => { await setup(); });
  afterEach(async () => { await db.close(); });

  it('fim de semana repete o de duas semanas antes e não repete quem trabalhou no anterior', async () => {
    for (const k of ['m1', 'm2', 'm3', 'm4', 'c1', 'c2', 'c3', 'c4']) {
      await post('/api/people', { name: `Pessoa ${k}`, role: k[0] === 'm' ? 'motorista' : 'cobrador', shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: true }).expect(201);
    }
    const l = (await post('/api/lines', { code: '0.783', description: null, active: true }).expect(201)).body.id;
    const b1 = (await post('/api/buses', { fleetNumber: '1', plate: '', active: true }).expect(201)).body.id;
    const b2 = (await post('/api/buses', { fleetNumber: '2', plate: '', active: true }).expect(201)).body.id;
    await post('/api/services', { weekday: 6, lineId: l, busId: b1, startTime: '05:00', endTime: '11:00', shiftName: 'Manhã', active: true }).expect(201);
    await post('/api/services', { weekday: 6, lineId: l, busId: b2, startTime: '12:00', endTime: '18:00', shiftName: 'Tarde', active: true }).expect(201);
    const key = (e: Entry) => `${e.serviceId}|${e.driverId}|${e.conductorId}`;
    const ids = (es: Entry[]) => new Set(es.flatMap((e) => [e.driverId, e.conductorId]));
    const gen = async (sat: string) => {
      const g = (await post('/api/schedules/generate', { saturday: sat }).expect(200)).body;
      expect(g.unfilled).toEqual([]);
      const s = (await post('/api/schedules', { saturday: sat, entries: g.entries }).expect(201)).body;
      await post(`/api/schedules/${s.id}/confirm`, { version: s.version }).expect(200);
      return g;
    };
    const a = await gen('2026-12-05');
    const b = await gen('2026-12-12');
    expect([...ids(b.entries)].some((x) => ids(a.entries).has(x))).toBe(false); // sábado não
    const c = await gen('2026-12-19');
    expect(c.basedOn).toBe('2026-12-05');
    expect(c.entries.map(key).sort()).toEqual(a.entries.map(key).sort()); // sábado sim: igual ao de duas semanas antes
  });
});
