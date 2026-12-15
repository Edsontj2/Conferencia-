import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase } from '../server/db';
import { regimeOff } from '../shared/week';
import type { Person } from '../shared/types';

const H = { 'X-Requested-With': 'EscalaBus' };
type E = { date: string; driverId: number | null; conductorId: number | null };

describe('semana completa no 5x2 com pouca gente', () => {
  it('cobre todas as vagas sem passar de 5 dias e sem ninguém trabalhar na folga', async () => {
    let filled = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const db = await openDatabase();
      const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
      await prepareDatabase(opts);
      await db.tx('real', (q) => q("INSERT INTO settings (key, value) VALUES ('regime', '5x2') ON CONFLICT (key) DO UPDATE SET value = excluded.value"));
      const agent = request.agent(createApp(opts));
      const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);
      await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
      for (let i = 0; i < 4; i++) for (const role of ['motorista', 'cobrador']) {
        await post('/api/people', { name: `Pessoa ${String.fromCharCode(65 + i)} ${role}`, role, shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: true }).expect(201);
      }
      const l = (await post('/api/lines', { code: '0.783', description: null, active: true }).expect(201)).body.id;
      for (const wd of [8, 6, 0]) for (const [s, e] of [['05:00', '11:00'], ['12:00', '18:00']]) {
        await post('/api/services', { weekday: wd, lineId: l, busId: null, startTime: s, endTime: e, shiftName: 'Geral', active: true }).expect(201);
      }
      const r = (await post('/api/week/full', { monday: '2026-12-14', seed }).expect(200)).body;
      expect(r.over).toBe(0);
      const wk = (await agent.get('/api/week/2026-12-14')).body;
      const we = (await agent.get('/api/weekend/2026-12-19')).body;
      expect(we.issues.filter((i: { severity: string }) => i.severity === 'error')).toEqual([]);
      // ninguém trabalha no dia da folga (fixa ou do rodízio 5x2)
      expect([...wk.issues, ...we.issues].filter((i: { code: string }) => i.code === 'DAY_OFF')).toEqual([]);
      const ppl = (await agent.get('/api/catalog')).body.people as Person[];
      for (const e of [...wk.schedule.entries, ...we.schedule.entries] as E[]) for (const id of [e.driverId, e.conductorId]) {
        if (id != null) expect(regimeOff(ppl.find((p) => p.id === id)!, e.date, '5x2')).toBeNull();
      }
      const all: E[] = [...wk.schedule.entries, ...we.schedule.entries];
      const days = new Map<number, Set<string>>();
      for (const e of all) for (const id of [e.driverId, e.conductorId]) if (id != null) { if (!days.has(id)) days.set(id, new Set()); days.get(id)!.add(e.date); }
      for (const ds of days.values()) expect(ds.size).toBeLessThanOrEqual(5);
      if (r.week.unfilled + r.weekend.unfilled === 0) filled++;
      else console.log(`seed ${seed}: semana ${r.week.unfilled} vaga(s), fim de semana ${r.weekend.unfilled} vaga(s)`);
    }
    // 4 pessoas por função (20 dias de trabalho) para 14 vagas: cobre tudo com dobra (manhã + tarde) quando falta gente
    expect(filled).toBe(5);
  }, 120_000);
});
