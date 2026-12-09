import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase } from '../server/db';

const H = { 'X-Requested-With': 'EscalaBus' };

describe('limpar notificações', () => {
  it('aviso limpo some para o usuário e os outros continuam', async () => {
    const db = await openDatabase();
    const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    const agent = request.agent(createApp(opts));
    await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    const before = (await agent.get('/api/notifications?today=2026-12-09').set(H).expect(200)).body as { id: string }[];
    expect(before.length).toBeGreaterThan(1);
    await agent.post('/api/notifications/dismiss').set(H).send({ ids: [before[0].id] }).expect(200);
    const after = (await agent.get('/api/notifications?today=2026-12-09').set(H).expect(200)).body as { id: string }[];
    expect(after.map((n) => n.id)).toEqual(before.slice(1).map((n) => n.id));
    // limpar tudo
    await agent.post('/api/notifications/dismiss').set(H).send({ ids: after.map((n) => n.id) }).expect(200);
    expect((await agent.get('/api/notifications?today=2026-12-09').set(H).expect(200)).body).toEqual([]);
    // entrada inválida não quebra
    await agent.post('/api/notifications/dismiss').set(H).send({ ids: [1, null, 'x'.repeat(500)] }).expect(200);
  });
});
