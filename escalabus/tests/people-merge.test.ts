import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase } from '../server/db';

const H = { 'X-Requested-With': 'EscalaBus' };

describe('ligar cadastros da mesma pessoa', () => {
  it('passa escalas, faltas e importadas para quem fica, guarda o apelido e remove o repetido', async () => {
    const db = await openDatabase();
    const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    const agent = request.agent(createApp(opts));
    const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);
    await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    const mk = async (name: string, role: string, whatsapp: string | null = null) =>
      (await post('/api/people', { name, role, shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp, active: true }).expect(201)).body.id as number;
    const teixeira = await mk('Edson Teixeira', 'motorista');
    const junior = await mk('Edson Junior', 'motorista', '+55 61 99999-0000');
    const ana = await mk('Ana Paula', 'cobrador');
    const l = (await post('/api/lines', { code: '0.783', description: null, active: true }).expect(201)).body.id;
    await post('/api/services', { weekday: 8, lineId: l, busId: null, startTime: '05:00', endTime: '11:00', shiftName: 'Geral', active: true }).expect(201);
    // escala da semana com o EDSON JUNIOR em todos os dias
    const g = (await post('/api/week/generate', { monday: '2026-12-07' }).expect(200)).body;
    const entries = g.entries.map((e: Record<string, unknown>) => ({ ...e, driverId: junior, driverName: 'EDSON JUNIOR', conductorId: ana, conductorName: 'ANA PAULA' }));
    await post('/api/week', { monday: '2026-12-07', entries }).expect(201);
    await post('/api/occurrences', { personId: junior, kind: 'ausencia', dateFrom: '2026-12-20', dateTo: '2026-12-20' }).expect(201);
    const extra = (await post('/api/extras/quick', { date: '2026-12-24', file: { name: 'e.csv', mime: 'text/csv', data: Buffer.from('HORA;MOTORISTA;COBRADOR\n05:00;EDSON JUNIOR;ANA PAULA\n').toString('base64') } }).expect(201)).body;
    expect(extra.schedule.rows[0].driverId).toBe(junior);

    // função diferente não liga
    await post('/api/people/merge', { keep: teixeira, drop: ana }).expect(409);
    const r = (await post('/api/people/merge', { keep: teixeira, drop: junior }).expect(200)).body;
    expect(r.dropped.toUpperCase()).toBe('EDSON JUNIOR');
    expect(r).toMatchObject({ schedules: 5, imported: 1, occurrences: 1 });

    const cat = (await agent.get('/api/catalog')).body.people;
    expect(cat.some((p: { id: number }) => p.id === junior)).toBe(false);
    const kept = cat.find((p: { id: number }) => p.id === teixeira);
    expect(kept.aliases).toEqual(['EDSON JUNIOR']);
    expect(kept.whatsapp).toBeTruthy(); // copiou o telefone que o repetido tinha
    const wk = (await agent.get('/api/week/2026-12-07')).body.schedule.entries;
    expect(wk.every((e: { driverId: number; driverName: string }) => e.driverId === teixeira && e.driverName.toUpperCase() === 'EDSON TEIXEIRA')).toBe(true);
    const occ = (await agent.get('/api/occurrences?from=2026-12-01&to=2026-12-31')).body;
    expect(occ[0].personId).toBe(teixeira);
    expect((await agent.get(`/api/extras/${extra.schedule.id}`)).body.rows[0].driverId).toBe(teixeira);

    // daqui para frente, "EDSON JUNIOR" numa escala importada já liga ao EDSON TEIXEIRA
    const again = (await post('/api/extras/quick', { date: '2026-12-31', file: { name: 'e.csv', mime: 'text/csv', data: Buffer.from('HORA;MOTORISTA;COBRADOR\n05:00;EDSON JUNIOR;ANA PAULA\n').toString('base64') } }).expect(201)).body;
    expect(again.schedule.rows[0].driverId).toBe(teixeira);
    expect(again.created).toEqual([]);
  });
});
