import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase } from '../server/db';
import type { Entry } from '../shared/types';

const H = { 'X-Requested-With': 'EscalaBus' };
type W = { date: string; startTime: string; driverId: number | null };

async function setup() {
  const db = await openDatabase();
  const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
  await prepareDatabase(opts);
  const agent = request.agent(createApp(opts));
  const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);
  await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
  // fora do turno DESLIGADO: turno vira regra
  await db.tx('real', (q) => q("INSERT INTO settings (key, value) VALUES ('allowOutsideShift', 'false') ON CONFLICT (key) DO UPDATE SET value = excluded.value"));
  expect((await agent.get('/api/catalog')).body.settings.allowOutsideShift).toBe(false);
  const manha = { shiftName: 'Manhã', availStart: '04:00', availEnd: '12:00' };
  const tarde = { shiftName: 'Tarde', availStart: '11:00', availEnd: '20:00' };
  const ids: number[] = [];
  for (const [n, r, t] of [['Edson Texeira', 'motorista', manha], ['Renan Alves', 'motorista', tarde], ['Paulo Souza', 'motorista', manha], ['Jose Lima', 'motorista', tarde],
    ['Ana Paula', 'cobrador', manha], ['Iuri Sousa', 'cobrador', tarde], ['Edna Aparecida', 'cobrador', manha], ['Kamila Texeira', 'cobrador', tarde]] as const) {
    ids.push((await post('/api/people', { name: n, role: r, ...t, whatsapp: null, active: true }).expect(201)).body.id);
  }
  const l = (await post('/api/lines', { code: '141.1', description: null, active: true }).expect(201)).body.id;
  return { agent, post, ids, l };
}

describe('na dobra (sobra) o turno da pessoa não vale', () => {
  it('fim de semana: pessoa da manhã faz manhã e tarde no sábado e a escala salva', async () => {
    const { post, ids, l } = await setup();
    for (const [wd, s, e] of [[6, '05:00', '11:00'], [6, '11:00', '18:53'], [0, '05:00', '11:00'], [0, '11:00', '18:53']] as const) {
      await post('/api/services', { weekday: wd, lineId: l, busId: null, startTime: s, endTime: e, shiftName: s < '11:00' ? 'Manhã' : 'Tarde', active: true }).expect(201);
    }
    await post('/api/occurrences', { personId: ids[0], kind: 'sobra', dateFrom: '2026-12-13', doubleDate: '2026-12-12' }).expect(201);
    const g = (await post('/api/schedules/generate', { saturday: '2026-12-12' }).expect(200)).body;
    const edson = g.entries.filter((e: Entry) => e.driverId === ids[0]);
    expect(edson.map((e: Entry) => `${e.date} ${e.startTime}`).sort()).toEqual(['2026-12-12 05:00', '2026-12-12 11:00']);
    expect(g.issues.filter((i: { severity: string }) => i.severity === 'error')).toEqual([]);
    await post('/api/schedules', { saturday: '2026-12-12', entries: g.entries }).expect(201);
  });

  it('semana: pessoa da manhã faz manhã e tarde no dia da dobra', async () => {
    const { agent, post, ids, l } = await setup();
    for (const [s, e] of [['05:00', '11:00'], ['11:00', '18:53']] as const) {
      await post('/api/services', { weekday: 8, lineId: l, busId: null, startTime: s, endTime: e, shiftName: s < '11:00' ? 'Manhã' : 'Tarde', active: true }).expect(201);
    }
    await post('/api/occurrences', { personId: ids[0], kind: 'sobra', dateFrom: '2026-12-11', doubleDate: '2026-12-10' }).expect(201);
    const g = (await post('/api/week/generate', { monday: '2026-12-07' }).expect(200)).body;
    const thu = g.entries.filter((e: W) => e.date === '2026-12-10' && e.driverId === ids[0]).map((e: W) => e.startTime).sort();
    expect(thu).toEqual(['05:00', '11:00']);
    expect(g.entries.some((e: W) => e.date === '2026-12-11' && e.driverId === ids[0])).toBe(false);
    await post('/api/week', { monday: '2026-12-07', entries: g.entries }).expect(201);
    const issues = (await agent.get('/api/week/2026-12-07')).body.issues as { code: string; message: string }[];
    expect(issues.filter((i) => i.code === 'OUTSIDE_SHIFT' && i.message.includes('EDSON'))).toEqual([]);
  });
});
