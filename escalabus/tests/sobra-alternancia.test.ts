import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase } from '../server/db';
import type { Entry } from '../shared/types';

const H = { 'X-Requested-With': 'EscalaBus' };

describe('sobra x sábado sim, sábado não', () => {
  it('quem dobra no sábado para folgar no domingo pode trabalhar mesmo tendo trabalhado no sábado anterior', async () => {
    const db = await openDatabase();
    const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    await db.tx('real', (q) => q("INSERT INTO settings (key, value) VALUES ('weekendAlternation', 'true') ON CONFLICT (key) DO UPDATE SET value = excluded.value"));
    const agent = request.agent(createApp(opts));
    const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);
    await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    const ids: number[] = [];
    for (const [n, r] of [['Edson Texeira', 'motorista'], ['Renan Alves', 'motorista'], ['Paulo Souza', 'motorista'], ['Jose Lima', 'motorista'],
      ['Ana Paula', 'cobrador'], ['Iuri Sousa', 'cobrador'], ['Edna Aparecida', 'cobrador'], ['Kamila Texeira', 'cobrador']] as const) {
      ids.push((await post('/api/people', { name: n, role: r, shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: true }).expect(201)).body.id);
    }
    const edson = ids[0];
    const l = (await post('/api/lines', { code: '141.1', description: null, active: true }).expect(201)).body.id;
    await post('/api/services', { weekday: 6, lineId: l, busId: null, startTime: '05:00', endTime: '11:00', shiftName: 'Manhã', active: true }).expect(201);
    await post('/api/services', { weekday: 6, lineId: l, busId: null, startTime: '11:00', endTime: '18:53', shiftName: 'Tarde', active: true }).expect(201);
    await post('/api/services', { weekday: 0, lineId: l, busId: null, startTime: '06:00', endTime: '12:00', shiftName: 'Manhã', active: true }).expect(201);

    // sábado 05/12: Edson trabalha e a escala é confirmada
    const g1 = (await post('/api/schedules/generate', { saturday: '2026-12-05' }).expect(200)).body;
    // escala fixa: Edson na manhã de sábado; cada pessoa num serviço só
    const slot = (e: Entry) => (e.date === '2026-12-05' ? (e.startTime === '05:00' ? 0 : 1) : 2);
    const es1 = g1.entries.map((e: Entry) => ({ ...e, driverId: ids[slot(e)], driverName: '', conductorId: ids[4 + slot(e)], conductorName: '' }));
    const s1 = (await post('/api/schedules', { saturday: '2026-12-05', entries: es1 }).expect(201)).body;
    await post(`/api/schedules/${s1.id}/confirm`, { version: s1.version }).expect(200);

    // sem sobra: escalar o Edson no sábado 12/12 viola a alternância
    const g2 = (await post('/api/schedules/generate', { saturday: '2026-12-12' }).expect(200)).body;
    const sat = g2.entries.find((e: Entry) => e.date === '2026-12-12')!;
    const withEdson = g2.entries.map((e: Entry) => (e.id === sat.id ? { ...e, driverId: edson, driverName: 'EDSON TEXEIRA' } : e.driverId === edson ? { ...e, driverId: null, driverName: '' } : e));
    const bad = (await post('/api/schedules', { saturday: '2026-12-12', entries: withEdson }).expect(422)).body;
    expect(JSON.stringify(bad)).toContain('WEEKLY_PREV');

    // com a sobra (folga domingo 13, dobra sábado 12) a alternância não vale para ele no sábado
    await post('/api/occurrences', { personId: edson, kind: 'sobra', dateFrom: '2026-12-13', doubleDate: '2026-12-12' }).expect(201);
    const g3 = (await post('/api/schedules/generate', { saturday: '2026-12-12' }).expect(200)).body;
    expect(g3.entries.filter((e: Entry) => e.date === '2026-12-12' && e.driverId === edson)).toHaveLength(2);
    expect(g3.entries.some((e: Entry) => e.date === '2026-12-13' && e.driverId === edson)).toBe(false);
    expect(g3.issues.filter((i: { code: string }) => i.code === 'WEEKLY_PREV')).toEqual([]);
    await post('/api/schedules', { saturday: '2026-12-12', entries: g3.entries }).expect(201);
  });
});
