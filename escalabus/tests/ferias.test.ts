import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase } from '../server/db';

const H = { 'X-Requested-With': 'EscalaBus' };
let agent: ReturnType<typeof request.agent>;
const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);
type E = { date: string; driverId: number | null; conductorId: number | null };
const ids: number[] = [];

describe('férias (de/até) no cadastro', () => {
  beforeEach(async () => {
    const db = await openDatabase();
    const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    agent = request.agent(createApp(opts));
    await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    ids.length = 0;
    for (const [n, r] of [['Edson Texeira', 'motorista'], ['Renan Alves', 'motorista'], ['Paulo Souza', 'motorista'], ['Ana Paula', 'cobrador'], ['Iuri Sousa', 'cobrador'], ['Edna Aparecida', 'cobrador']] as const) {
      ids.push((await post('/api/people', { name: n, role: r, shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: true }).expect(201)).body.id);
    }
    const l = (await post('/api/lines', { code: '0.783', description: null, active: true }).expect(201)).body.id;
    await post('/api/services', { weekday: 8, lineId: l, busId: null, startTime: '05:00', endTime: '11:00', shiftName: 'Manhã', active: true }).expect(201);
    for (const wd of [6, 0]) await post('/api/services', { weekday: wd, lineId: l, busId: null, startTime: '05:00', endTime: '11:00', shiftName: 'Manhã', active: true }).expect(201);
  });

  const setFerias = async (id: number, de: string | null, ate: string | null, expect400 = false) => {
    const p = (await agent.get('/api/catalog')).body.people.find((x: { id: number }) => x.id === id);
    return agent.put(`/api/people/${id}`).set(H).send({ ...p, whatsapp: p.whatsapp ?? null, feriasDe: de, feriasAte: ate }).expect(expect400 ? 400 : 200);
  };

  it('salva, valida e não escala ninguém de férias (semana e fim de semana)', async () => {
    await setFerias(ids[0], '2026-12-10', '2026-12-05', true); // até antes de "de"
    await setFerias(ids[0], '2026-12-10', null, true); // falta o "até"
    // todos os motoristas de férias menos o Paulo: ele cobre tudo
    await setFerias(ids[0], '2026-12-07', '2026-12-31');
    await setFerias(ids[1], '2026-12-09', '2026-12-13');
    const p = (await agent.get('/api/catalog')).body.people.find((x: { id: number }) => x.id === ids[0]);
    expect(p).toMatchObject({ feriasDe: '2026-12-07', feriasAte: '2026-12-31' });

    const g = (await post('/api/week/generate', { monday: '2026-12-07' }).expect(200)).body;
    expect(g.entries.some((e: E) => e.driverId === ids[0])).toBe(false);
    expect(g.entries.filter((e: E) => e.driverId === ids[1]).map((e: E) => e.date)).toEqual(expect.not.arrayContaining(['2026-12-09', '2026-12-10', '2026-12-11']));

    const w = (await post('/api/schedules/generate', { saturday: '2026-12-12' }).expect(200)).body;
    expect(w.entries.some((e: E) => e.driverId === ids[0] || e.driverId === ids[1])).toBe(false);

    // colocar à mão quem está de férias é erro, com a palavra férias
    const manual = w.entries.map((e: E, i: number) => (i === 0 ? { ...e, driverId: ids[0], driverName: 'EDSON TEXEIRA' } : e));
    const bad = (await post('/api/schedules', { saturday: '2026-12-12', entries: manual }).expect(422)).body;
    expect(JSON.stringify(bad)).toMatch(/férias/);

    // tirar as férias: volta a poder ser escalado
    await setFerias(ids[0], null, null);
    expect((await agent.get('/api/catalog')).body.people.find((x: { id: number }) => x.id === ids[0]).feriasDe).toBeNull();
  });
});
