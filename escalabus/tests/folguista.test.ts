import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase, type Database } from '../server/db';

const H = { 'X-Requested-With': 'EscalaBus' };
let db: Database;
let agent: ReturnType<typeof request.agent>;
const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);
type E = { date: string; serviceId: number | null; driverId: number | null; conductorId: number | null };
const ids: Record<string, number> = {};
const person = (name: string, role: string, folguista = false) =>
  post('/api/people', { name, role, shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: true, folguista }).expect(201);

describe('folguista cobre as vagas que sobram', () => {
  beforeEach(async () => {
    db = await openDatabase();
    const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    agent = request.agent(createApp(opts));
    await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    for (const k of ['m1', 'm2', 'm3']) ids[k] = (await person(`Motorista ${k}`, 'motorista')).body.id;
    for (const k of ['c1', 'c2', 'c3']) ids[k] = (await person(`Cobrador ${k}`, 'cobrador')).body.id;
    ids.fm = (await person('Folguista Motorista', 'motorista', true)).body.id;
    ids.fc = (await person('Folguista Cobrador', 'cobrador', true)).body.id;
    const l = (await post('/api/lines', { code: '0.783', description: null, active: true }).expect(201)).body.id;
    for (const [s, e] of [['05:00', '11:00'], ['08:00', '14:00'], ['12:00', '18:00']]) {
      await post('/api/services', { weekday: 8, lineId: l, busId: null, startTime: s, endTime: e, shiftName: 'Geral', active: true }).expect(201);
      await post('/api/services', { weekday: 6, lineId: l, busId: null, startTime: s, endTime: e, shiftName: 'Geral', active: true }).expect(201);
    }
  });

  it('o cadastro guarda e devolve o folguista', async () => {
    const p = (await agent.get('/api/catalog')).body.people;
    expect(p.find((x: { id: number }) => x.id === ids.fm).folguista).toBe(true);
    expect(p.find((x: { id: number }) => x.id === ids.m1).folguista).toBe(false);
    const cur = p.find((x: { id: number }) => x.id === ids.m1);
    await agent.put(`/api/people/${ids.m1}`).set(H).send({ ...cur, folguista: true }).expect(200);
    expect((await agent.get('/api/catalog')).body.people.find((x: { id: number }) => x.id === ids.m1).folguista).toBe(true);
  });

  it('semana: folguista não é titular; cobre a falta; não repete a vaga na semana seguinte', async () => {
    const g1 = (await post('/api/week/generate', { monday: '2026-11-30' }).expect(200)).body;
    // 3 serviços e 3 titulares por função: o folguista fica de fora
    expect(g1.entries.some((e: E) => e.driverId === ids.fm || e.conductorId === ids.fc)).toBe(false);
    await post('/api/week', { monday: '2026-11-30', entries: g1.entries }).expect(201);

    // um titular falta na quarta: a vaga vai para o folguista (e não para outro titular dobrar)
    const wed = g1.entries.find((e: E) => e.date === '2026-12-02')!;
    await post('/api/occurrences', { personId: wed.driverId, kind: 'ausencia', dateFrom: '2026-12-09', dateTo: '2026-12-09' }).expect(201);
    const g2 = (await post('/api/week/generate', { monday: '2026-12-07' }).expect(200)).body;
    const fmDays = g2.entries.filter((e: E) => e.driverId === ids.fm).map((e: E) => e.date);
    expect(fmDays).toEqual(['2026-12-09']);
    expect(g2.unfilled).toBe(0);
    await post('/api/week', { monday: '2026-12-07', entries: g2.entries }).expect(201);

    // semana seguinte sem falta: o folguista não repete a vaga, o titular volta
    const g3 = (await post('/api/week/generate', { monday: '2026-12-14' }).expect(200)).body;
    expect(g3.entries.some((e: E) => e.driverId === ids.fm)).toBe(false);
    const wed3 = g3.entries.find((e: E) => e.date === '2026-12-16' && e.serviceId === wed.serviceId)!;
    expect(wed3.driverId).toBe(wed.driverId);
  });

  it('fim de semana: a vaga que sobra vai para o folguista', async () => {
    // primeiro fim de semana (nada a repetir): os fixos ficam com as vagas, o folguista não entra
    const g1 = (await post('/api/schedules/generate', { saturday: '2026-12-05' }).expect(200)).body;
    expect(g1.unfilled).toEqual([]);
    expect(g1.entries.some((e: E) => e.driverId === ids.fm || e.conductorId === ids.fc)).toBe(false);
    await post('/api/schedules', { saturday: '2026-12-05', entries: g1.entries }).expect(201);
    const satCond = g1.entries.find((e: E) => e.date === '2026-12-05' && e.conductorId != null && e.conductorId !== ids.fc)!.conductorId;
    await post('/api/occurrences', { personId: satCond, kind: 'ausencia', dateFrom: '2026-12-12', dateTo: '2026-12-12' }).expect(201);
    const g2 = (await post('/api/schedules/generate', { saturday: '2026-12-12' }).expect(200)).body;
    expect(g2.entries.some((e: E) => e.date === '2026-12-12' && e.conductorId === satCond)).toBe(false);
    expect(g2.entries.some((e: E) => e.date === '2026-12-12' && e.conductorId === ids.fc)).toBe(true);
    expect(g2.unfilled).toEqual([]);
  });

  it('prioridade nas vagas que sobram: quem dobra, depois as pessoas normais, por último o folguista', async () => {
    // mais uma pessoa normal sem serviço fixo (há 3 serviços e agora 4 motoristas normais)
    ids.m4 = (await person('Motorista Extra', 'motorista')).body.id;
    const g1 = (await post('/api/week/generate', { monday: '2026-11-30' }).expect(200)).body;
    await post('/api/week', { monday: '2026-11-30', entries: g1.entries }).expect(201);
    const holders = new Set(g1.entries.map((e: E) => e.driverId));
    const free = [ids.m1, ids.m2, ids.m3, ids.m4].find((id) => !holders.has(id))!;
    // um titular falta na terça: vai a pessoa normal que está livre, não o folguista
    const tue = g1.entries.find((e: E) => e.date === '2026-12-01')!;
    await post('/api/occurrences', { personId: tue.driverId, kind: 'ausencia', dateFrom: '2026-12-08', dateTo: '2026-12-08' }).expect(201);
    const g2 = (await post('/api/week/generate', { monday: '2026-12-07' }).expect(200)).body;
    expect(g2.entries.some((e: E) => e.driverId === ids.fm)).toBe(false);
    expect(g2.entries.some((e: E) => e.date === '2026-12-08' && e.driverId === free)).toBe(true);
    // com sobra: quem dobra na quarta pega a vaga antes de todos (inclusive da pessoa livre e do folguista)
    // falta quem faz 05:00–11:00; dobra quem faz 12:00–18:00 (horários que não se sobrepõem)
    const wedOf = (start: string) => (g1.entries as (E & { startTime: string })[]).find((e) => e.date === '2026-12-02' && e.startTime === start)!.driverId;
    const wedHolder = wedOf('05:00');
    const doubler = wedOf('12:00');
    await post('/api/occurrences', { personId: wedHolder, kind: 'ausencia', dateFrom: '2026-12-09', dateTo: '2026-12-09' }).expect(201);
    await post('/api/occurrences', { personId: doubler, kind: 'sobra', dateFrom: '2026-12-11', doubleDate: '2026-12-09' }).expect(201);
    const g3 = (await post('/api/week/generate', { monday: '2026-12-07' }).expect(200)).body;
    expect(g3.entries.filter((e: E) => e.date === '2026-12-09' && e.driverId === doubler)).toHaveLength(2);
    expect(g3.entries.some((e: E) => e.date === '2026-12-09' && e.driverId === ids.fm)).toBe(false);
  });
});
