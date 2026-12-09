import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase, type Database } from '../server/db';
import { MIGRATIONS } from '../server/migrations';
import { chatAssistant } from '../server/agent';

const H = { 'X-Requested-With': 'EscalaBus' };
let db: Database;
let agent: ReturnType<typeof request.agent>;
const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);
const list = async () => (await agent.get('/api/occurrences?from=2026-12-01&to=2026-12-31')).body as { kind: string; dateFrom: string; dateTo: string; doubleDate: string | null }[];
let edson = 0;

describe('faltas e sobras sem duplicar', () => {
  beforeEach(async () => {
    db = await openDatabase();
    const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    agent = request.agent(createApp(opts));
    await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    edson = (await post('/api/people', { name: 'Edson Texeira', role: 'motorista', shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: true }).expect(201)).body.id;
  });

  it('não grava repetido nem registros que se sobrepõem', async () => {
    const sobra = { personId: edson, kind: 'sobra', dateFrom: '2026-12-13', doubleDate: '2026-12-12' };
    await post('/api/occurrences', sobra).expect(201);
    expect((await post('/api/occurrences', sobra).expect(409)).body.error).toMatch(/já existe/);
    // ausência no domingo da sobra: já está coberta
    await post('/api/occurrences', { personId: edson, kind: 'ausencia', dateFrom: '2026-12-13', dateTo: '2026-12-13' }).expect(409);
    // ausência no dia da dobra: conflito
    expect((await post('/api/occurrences', { personId: edson, kind: 'ausencia', dateFrom: '2026-12-12', dateTo: '2026-12-12' }).expect(409)).body.error).toMatch(/sobra/);
    // outra sobra dobrando no mesmo sábado: conflito
    await post('/api/occurrences', { personId: edson, kind: 'sobra', dateFrom: '2026-12-14', doubleDate: '2026-12-12' }).expect(409);
    // ausência em período que se sobrepõe a outra ausência
    await post('/api/occurrences', { personId: edson, kind: 'ausencia', dateFrom: '2026-12-20', dateTo: '2026-12-22' }).expect(201);
    await post('/api/occurrences', { personId: edson, kind: 'ausencia', dateFrom: '2026-12-22', dateTo: '2026-12-24' }).expect(409);
    expect(await list()).toHaveLength(2);
  });

  it('sobra substitui a ausência do mesmo dia', async () => {
    await post('/api/occurrences', { personId: edson, kind: 'ausencia', dateFrom: '2026-12-13', dateTo: '2026-12-13' }).expect(201);
    await post('/api/occurrences', { personId: edson, kind: 'sobra', dateFrom: '2026-12-13', doubleDate: '2026-12-12' }).expect(201);
    const l = await list();
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ kind: 'sobra', dateFrom: '2026-12-13', doubleDate: '2026-12-12' });
  });

  it('o assistente pedindo duas vezes (com ausência e sobra juntas) não duplica', async () => {
    const plan = { reply: '', action: 'nenhuma', week: '2026-12-07', pins: [], absences: [{ person: 'Edson Texeira', days: ['dom'] }], sobras: [{ person: 'Edson Texeira', off: 'dom', double: 'sab' }] };
    for (let i = 0; i < 2; i++) {
      const tool = { tools: [{ name: 'alterar_escala_da_semana', args: plan }] };
      const steps: unknown[] = [tool, { text: 'ok' }];
      let k = 0;
      const client = { chat: { completions: { create: async () => {
        const st = steps[k++] as { tools?: { name: string; args: unknown }[]; text?: string };
        return { choices: [{ message: st.tools ? { role: 'assistant', content: null, tool_calls: st.tools.map((t, j) => ({ id: `c${j}`, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args) } })) } : { role: 'assistant', content: st.text } }] };
      } } } } as never;
      await db.tx('real', (q) => chatAssistant(q, 'admin', { message: 'edson dobra sábado e folga domingo' }, { client }));
    }
    const l = await list();
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ kind: 'sobra', dateFrom: '2026-12-13', doubleDate: '2026-12-12' });
  });

  it('limpeza dos registros antigos repetidos', async () => {
    const ins = (kind: string, from: string, dbl: string | null) => db.tx('real', (q) => q(`INSERT INTO occurrences (person_id, kind, date_from, date_to, double_date, note, created_at, created_by)
      VALUES (?, ?, ?, ?, ?, '', '2026-12-08T00:00:00Z', 'x')`, [edson, kind, from, from, dbl]));
    await ins('sobra', '2026-12-13', '2026-12-12');
    await ins('sobra', '2026-12-13', '2026-12-12');
    await ins('ausencia', '2026-12-13', null);
    await ins('ausencia', '2026-12-20', null);
    expect(await list()).toHaveLength(4);
    const sql = MIGRATIONS.find((m) => m.name === '010_data_occurrences_dedupe')!.sql;
    await db.tx('real', (q) => q(sql));
    const l = await list();
    expect(l.map((o) => `${o.kind} ${o.dateFrom}`).sort()).toEqual(['ausencia 2026-12-20', 'sobra 2026-12-13']);
  });
});
