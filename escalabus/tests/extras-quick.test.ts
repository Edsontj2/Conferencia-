import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase } from '../server/db';

const H = { 'X-Requested-With': 'EscalaBus' };
let agent: ReturnType<typeof request.agent>;
const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

describe('subir escala direto (dia + arquivo)', () => {
  beforeEach(async () => {
    delete process.env.ANTHROPIC_API_KEY; delete process.env.OPENAI_API_KEY;
    const db = await openDatabase();
    const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    agent = request.agent(createApp(opts));
    await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    await post('/api/people', { name: 'Edson Texeira', role: 'motorista', shiftName: 'Manhã', availStart: '04:00', availEnd: '12:00', whatsapp: null, active: true }).expect(201);
  });

  it('lê, liga os nomes, cadastra quem falta e publica sem etapa de confirmação', async () => {
    const csv = 'SEQ;CARRO;HORA;LINHA;REND.;JORNADA;MOTORISTA;COBRADOR\n1;541664;05:15;0.783;12:48;7h33;EDSON TEXEIRA;VINICIUS ALVES SOUZA\n2;541478;05:20;141.2;12:50;7h30;MATEUS BATISTA;\n';
    const r = (await post('/api/extras/quick', { date: '2026-12-24', file: { name: 'escala.csv', mime: 'text/csv', data: b64(csv) } }).expect(201)).body;
    expect(r.problem).toBeNull();
    expect(r.schedule).toMatchObject({ date: '2026-12-24', title: 'ESCALA', status: 'publicada' });
    expect(r.schedule.rows).toHaveLength(2);
    expect(r.schedule.rows[0]).toMatchObject({ bus: '541664', start: '05:15', line: '0.783', end: '12:48', driverName: 'EDSON TEXEIRA' });
    expect(r.schedule.rows[0].driverId).not.toBeNull();
    expect(r.created.map((c: { name: string }) => c.name).sort()).toEqual(['MATEUS BATISTA', 'VINICIUS ALVES SOUZA']);
    expect(r.unlinked).toBe(0);
    expect(r.schedule.files).toHaveLength(1);
    // aparece na lista como publicada
    const list = (await agent.get('/api/extras')).body.items;
    expect(list[0]).toMatchObject({ date: '2026-12-24', status: 'publicada', rows: 2, files: 1 });
  });

  it('sem conseguir ler a foto: guarda como rascunho com o arquivo e explica', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const r = (await post('/api/extras/quick', { date: '2026-12-24', file: { name: 'foto.png', mime: 'image/png', data: png } }).expect(201)).body;
    expect(r.problem).toMatch(/não configurada/);
    expect(r.schedule).toMatchObject({ status: 'rascunho' });
    expect(r.schedule.rows).toHaveLength(0);
    expect(r.schedule.files).toHaveLength(1);
  });

  it('valida dia e tipo de arquivo', async () => {
    await post('/api/extras/quick', { date: '', file: { name: 'a.csv', mime: 'text/csv', data: b64('x') } }).expect(400);
    await post('/api/extras/quick', { date: '2026-12-24', file: { name: 'a.exe', mime: 'application/x-msdownload', data: b64('x') } }).expect(400);
  });
});
