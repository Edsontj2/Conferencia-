import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase } from '../server/db';
import { regimeOff } from '../shared/week';

const H = { 'X-Requested-With': 'EscalaBus' };
type E = { date: string; driverId: number | null; conductorId: number | null };

describe('semana completa (segunda a domingo) no 5x2', () => {
  it('ninguém passa de 5 dias, ninguém trabalha na folga e as duas escalas saem sem erro', async () => {
    const db = await openDatabase();
    const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    await db.tx('real', (q) => q("INSERT INTO settings (key, value) VALUES ('regime', '5x2') ON CONFLICT (key) DO UPDATE SET value = excluded.value"));
    const agent = request.agent(createApp(opts));
    const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);
    await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    const people: { id: number; daysOff: number[]; quinzena?: boolean }[] = [];
    for (let i = 0; i < 12; i++) for (const role of ['motorista', 'cobrador']) {
      const daysOff = i < 4 ? [i + 1] : []; // 4 pessoas com só 1 folga fixa (cadastro do 6x1)
      const id = (await post('/api/people', { name: `Pessoa ${String.fromCharCode(65 + i)} ${role}`, role, shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: true, daysOff }).expect(201)).body.id;
      people.push({ id, daysOff });
    }
    const l = (await post('/api/lines', { code: '0.783', description: null, active: true }).expect(201)).body.id;
    for (const wd of [8, 6, 0]) for (const [s, e] of [['05:00', '11:00'], ['12:00', '18:00']]) {
      await post('/api/services', { weekday: wd, lineId: l, busId: null, startTime: s, endTime: e, shiftName: 'Geral', active: true }).expect(201);
    }
    // rascunho antigo do fim de semana com gente que vai trabalhar na semana: não pode atrapalhar
    const old = (await post('/api/schedules/generate', { saturday: '2026-12-19' }).expect(200)).body;
    await post('/api/schedules', { saturday: '2026-12-19', entries: old.entries }).expect(201);

    const r = (await post('/api/week/full', { monday: '2026-12-14', seed: 3 }).expect(200)).body;
    expect(r.notes).toEqual([]);
    expect(r.over).toBe(0);
    expect(r.week.unfilled + r.weekend.unfilled).toBe(0);
    expect(r.full).toBeGreaterThan(0);

    const wk = (await agent.get('/api/week/2026-12-14')).body;
    const we = (await agent.get('/api/weekend/2026-12-19')).body;
    const all: E[] = [...wk.schedule.entries, ...we.schedule.entries];
    const days = new Map<number, Set<string>>();
    for (const e of all) for (const id of [e.driverId, e.conductorId]) if (id != null) { if (!days.has(id)) days.set(id, new Set()); days.get(id)!.add(e.date); }
    for (const [id, ds] of days) {
      expect(ds.size).toBeLessThanOrEqual(5);
      const p = people.find((x) => x.id === id)!;
      for (const d of ds) expect(regimeOff(p, d, '5x2')).toBeNull();
    }
    expect(wk.issues.filter((i: { severity: string }) => i.severity === 'error')).toEqual([]);
    expect(we.issues.filter((i: { severity: string }) => i.severity === 'error')).toEqual([]);
    // cada pessoa com 1 folga fixa ganhou a 2ª folga no rodízio: no máximo 5 dias
    for (const p of people.filter((x) => x.daysOff.length === 1)) expect(days.get(p.id)?.size ?? 0).toBeLessThanOrEqual(5);
  });
});
