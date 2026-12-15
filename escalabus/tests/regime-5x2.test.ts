import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase, type Database } from '../server/db';
import { regimeOff, rotationOffDays } from '../shared/week';

const H = { 'X-Requested-With': 'EscalaBus' };
type E = { date: string; driverId: number | null; conductorId: number | null };

describe('rodízio 5x2 (sem folga fixa)', () => {
  it('2 folgas por semana, estáveis por pessoa e semana, que variam entre pessoas e semanas', () => {
    const a = rotationOffDays(7, '2026-12-14');
    expect(a).toHaveLength(2);
    expect(new Set(a).size).toBe(2);
    expect(a.every((d) => d >= '2026-12-14' && d <= '2026-12-20')).toBe(true);
    expect(rotationOffDays(7, '2026-12-14')).toEqual(a);
    const byDay = new Map<string, number>();
    for (let id = 1; id <= 700; id++) for (const d of rotationOffDays(id, '2026-12-14')) byDay.set(d, (byDay.get(d) ?? 0) + 1);
    expect(byDay.size).toBe(7); // todos os dias da semana aparecem
    expect(byDay.get('2026-12-20')).toBe(350); // domingo: metade da equipe
    for (const [d, n] of byDay) if (d !== '2026-12-20') expect(n).toBeGreaterThan(120); // ~175 por dia: bem distribuído
    const weeks = new Set(['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'].map((m) => rotationOffDays(7, m).map((d) => new Date(`${d}T12:00:00Z`).getUTCDay()).join()));
    expect(weeks.size).toBeGreaterThan(1);
    // domingo sim, domingo não, para todo mundo
    const mondays = Array.from({ length: 12 }, (_, k) => new Date(Date.parse('2026-11-02T12:00:00Z') + k * 7 * 86_400_000).toISOString().slice(0, 10));
    for (let id = 1; id <= 300; id++) {
      const sundays = mondays.map((m) => rotationOffDays(id, m).some((d) => new Date(`${d}T12:00:00Z`).getUTCDay() === 0));
      for (let k = 0; k + 1 < sundays.length; k++) expect(sundays[k]).not.toBe(sundays[k + 1]);
      for (const m of mondays) expect(new Set(rotationOffDays(id, m)).size).toBe(2);
    }
    // folga fixa do cadastro manda; no 6x1 não há rodízio
    expect(regimeOff({ id: 7, daysOff: [0] }, '2026-12-20', '5x2')).toBe('fixa');
    expect(regimeOff({ id: 7, daysOff: [0] }, '2026-12-19', '5x2')).toBeNull();
    expect(regimeOff({ id: 7, daysOff: [] }, a[0], '6x1')).toBeNull();
    expect(regimeOff({ id: 7, daysOff: [] }, a[0], '5x2')).toBe('rodizio');
  });
});

describe('5x2 nas escalas', () => {
  let db: Database; let agent: ReturnType<typeof request.agent>;
  const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);
  const people: { id: number; name: string; role: string; daysOff: number[] }[] = [];
  beforeEach(async () => {
    db = await openDatabase();
    const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    await db.tx('real', (q) => q("INSERT INTO settings (key, value) VALUES ('regime', '5x2') ON CONFLICT (key) DO UPDATE SET value = excluded.value"));
    agent = request.agent(createApp(opts));
    await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    people.length = 0;
    const names = ['Zeca Moura', 'Ana Lima', 'Bruno Reis', 'Carla Dias', 'Davi Melo', 'Elias Rosa', 'Fabio Nunes', 'Gil Prado'];
    for (const [i, n] of names.entries()) {
      for (const role of ['motorista', 'cobrador']) {
        const daysOff = i === 0 ? [0] : []; // Zeca: folga fixa no domingo
        const id = (await post('/api/people', { name: `${n} ${role === 'motorista' ? 'M' : 'C'}`, role, shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: true, daysOff }).expect(201)).body.id;
        people.push({ id, name: n, role, daysOff });
      }
    }
    const l = (await post('/api/lines', { code: '0.783', description: null, active: true }).expect(201)).body.id;
    for (const wd of [8, 6, 0]) await post('/api/services', { weekday: wd, lineId: l, busId: null, startTime: '05:00', endTime: '11:00', shiftName: 'Geral', active: true }).expect(201);
  });

  it('ninguém é escalado na folga (rodízio ou fixa), na semana nem no fim de semana', async () => {
    const off = (id: number, d: string) => regimeOff(people.find((p) => p.id === id)!, d, '5x2');
    const w = (await post('/api/week/generate', { monday: '2026-12-14' }).expect(200)).body;
    for (const e of w.entries as E[]) for (const id of [e.driverId, e.conductorId]) if (id != null) expect(off(id, e.date)).toBeNull();
    expect(w.issues.filter((i: { code: string }) => i.code === 'DAY_OFF')).toEqual([]);
    const s = (await post('/api/schedules/generate', { saturday: '2026-12-19' }).expect(200)).body;
    for (const e of s.entries as E[]) for (const id of [e.driverId, e.conductorId]) if (id != null) expect(off(id, e.date)).toBeNull();
    const zeca = people[0].id;
    expect(s.entries.some((e: E) => e.date === '2026-12-20' && e.driverId === zeca)).toBe(false);
    // escalar à mão na folga é erro com o motivo
    const sun = s.entries.find((e: E) => e.date === '2026-12-20');
    const bad = s.entries.map((e: E) => (e === sun ? { ...e, driverId: zeca, driverName: 'ZECA MOURA M' } : e));
    expect(JSON.stringify((await post('/api/schedules', { saturday: '2026-12-19', entries: bad }).expect(422)).body)).toMatch(/folga fixa/);
  });

  it('a tela recebe quem folga em cada dia, em ordem alfabética e com o motivo', async () => {
    const wk = (await agent.get('/api/week/2026-12-14')).body;
    expect(Object.keys(wk.off)).toEqual(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']);
    for (const list of Object.values(wk.off) as { name: string; reason: string }[][]) {
      const names = list.map((x) => x.name);
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' })));
      expect(list.every((x) => x.reason === 'rodizio' || x.reason === 'fixa')).toBe(true);
    }
    const we = (await agent.get('/api/weekend/2026-12-19')).body;
    expect(we.off['2026-12-20'].some((x: { name: string; reason: string }) => x.name.startsWith('Zeca') && x.reason === 'fixa')).toBe(true);
    // em 7 dias, cada pessoa sem folga fixa folga exatamente 2
    const all = { ...wk.off, ...we.off } as Record<string, { id: number }[]>;
    const ana = people.find((p) => p.name === 'Ana Lima')!.id;
    expect(Object.values(all).filter((l) => l.some((x) => x.id === ana))).toHaveLength(2);
  });
});
