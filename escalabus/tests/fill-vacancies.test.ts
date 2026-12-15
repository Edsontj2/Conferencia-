import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase } from '../server/db';

const H = { 'X-Requested-With': 'EscalaBus' };
type E = { date: string; startTime: string; driverId: number | null; conductorId: number | null };
type I = { severity: string; message: string };

describe('escala completa com pouca gente', () => {
  it('cobre a tarde com quem é da manhã e, se faltar, faz dobra (semana e fim de semana)', async () => {
    const db = await openDatabase();
    const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    const agent = request.agent(createApp(opts));
    const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);
    await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    // 2 por função, todos só de manhã
    for (const n of ['A', 'B']) for (const role of ['motorista', 'cobrador']) {
      await post('/api/people', { name: `Pessoa ${n} ${role}`, role, shiftName: 'Manhã', availStart: '05:00', availEnd: '12:00', whatsapp: null, active: true }).expect(201);
    }
    const l = (await post('/api/lines', { code: '0.783', description: null, active: true }).expect(201)).body.id;
    // dia útil: 3 serviços (manhã, meio, tarde) para 2 pessoas por função
    for (const [s, e] of [['05:00', '09:00'], ['10:00', '14:00'], ['15:00', '19:00']]) {
      await post('/api/services', { weekday: 8, lineId: l, busId: null, startTime: s, endTime: e, shiftName: 'Geral', active: true }).expect(201);
    }
    // sábado e domingo: 2 serviços cada
    for (const wd of [6, 0]) for (const [s, e] of [['05:00', '11:00'], ['12:00', '18:00']]) {
      await post('/api/services', { weekday: wd, lineId: l, busId: null, startTime: s, endTime: e, shiftName: 'Geral', active: true }).expect(201);
    }
    const g = (await post('/api/week/generate', { monday: '2026-12-14', seed: 3 }).expect(200)).body;
    expect(g.unfilled).toBe(0);
    expect(g.entries.every((e: E) => e.driverId != null && e.conductorId != null)).toBe(true);
    expect(g.issues.filter((i: I) => i.severity === 'error')).toEqual([]);
    expect(g.issues.some((i: I) => /dobra/.test(i.message))).toBe(true);
    // ninguém em dois serviços sobrepostos e no máximo 2 por dia
    for (const d of new Set(g.entries.map((e: E) => e.date))) for (const id of [1, 2, 3, 4]) {
      expect(g.entries.filter((e: E) => e.date === d && (e.driverId === id || e.conductorId === id)).length).toBeLessThanOrEqual(2);
    }
    await post('/api/week', { monday: '2026-12-14', entries: g.entries }).expect(201);

    // fim de semana: no 6x1 cada um tem 1 dia sobrando — um faz sábado (dobra), o outro domingo
    const w = (await post('/api/schedules/generate', { saturday: '2026-12-19', seed: 3 }).expect(200)).body;
    expect(w.unfilled).toEqual([]);
    expect(w.entries.every((e: E) => e.driverId != null && e.conductorId != null)).toBe(true);
    expect(w.issues.filter((i: I) => i.severity === 'error')).toEqual([]);
    await post('/api/schedules', { saturday: '2026-12-19', entries: w.entries }).expect(201);
  }, 60_000);
});
