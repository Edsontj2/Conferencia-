import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase, type Database } from '../server/db';
import { chatAssistant } from '../server/agent';

const H = { 'X-Requested-With': 'EscalaBus' };
let db: Database;
let agent: ReturnType<typeof request.agent>;
const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);

function fakeClient(script: ({ tools: { name: string; args: Record<string, unknown> }[] } | { text: string })[]) {
  const seen: { role: string; content?: unknown }[][] = [];
  let i = 0;
  const client = { chat: { completions: { create: async (req: { messages: { role: string; content?: unknown }[] }) => {
    seen.push(JSON.parse(JSON.stringify(req.messages)));
    const step = script[i++] ?? { text: 'fim' };
    const message = 'text' in step ? { role: 'assistant', content: step.text, refusal: null }
      : { role: 'assistant', content: null, refusal: null, tool_calls: step.tools.map((t, k) => ({ id: `c${i}-${k}`, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args) } })) };
    return { choices: [{ message }] };
  } } } };
  return { client: client as never, seen };
}
const results = (msgs: { role: string; content?: unknown }[]) => msgs.filter((m) => m.role === 'tool').map((m) => JSON.parse(String(m.content)));

type E = { date: string; driverId: number | null; conductorId: number | null };
const daysOf = (es: E[], id: number) => es.filter((e) => e.driverId === id || e.conductorId === id).map((e) => e.date).sort();

const MON = '2026-12-07';
const ids: Record<string, number> = {};
async function run(args: Record<string, unknown>, tool = 'alterar_escala_da_semana') {
  const { client, seen } = fakeClient([{ tools: [{ name: tool, args }] }, { text: 'ok' }]);
  await db.tx('real', (q) => chatAssistant(q, 'admin', { message: 'pedido' }, { client }));
  return results(seen[1])[0];
}

describe('assistente monta escala respeitando ausência e sobra (dobra)', () => {
  beforeEach(async () => {
    db = await openDatabase();
    const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    agent = request.agent(createApp(opts));
    await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    const people = [['m1', 'Mateus Batista', 'motorista'], ['m2', 'Renan Alves', 'motorista'], ['m3', 'Jose Ferreira', 'motorista'], ['m4', 'Paulo Souza', 'motorista'],
      ['c1', 'Ana Paula', 'cobrador'], ['c2', 'Kamila Texeira', 'cobrador'], ['c3', 'Iuri Sousa', 'cobrador'], ['c4', 'Edna Aparecida', 'cobrador']] as const;
    for (const [k, name, role] of people) ids[k] = (await post('/api/people', { name, role, shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: true }).expect(201)).body.id;
    const l = (await post('/api/lines', { code: '0.783', description: null, active: true }).expect(201)).body.id;
    for (const [s, e] of [['05:00', '11:00'], ['12:00', '18:00']]) {
      await post('/api/services', { weekday: 8, lineId: l, busId: null, startTime: s, endTime: e, shiftName: s < '12:00' ? 'Manhã' : 'Tarde', active: true }).expect(201);
      for (const wd of [6, 0]) await post('/api/services', { weekday: wd, lineId: l, busId: null, startTime: s, endTime: e, shiftName: s < '12:00' ? 'Manhã' : 'Tarde', active: true }).expect(201);
    }
  });

  it('A) gerar a semana com ausência e sobra no mesmo pedido', async () => {
    const out = await run({ reply: '', action: 'gerar', week: MON, pins: [],
      absences: [{ person: 'Mateus Batista', days: ['qua'] }], sobras: [{ person: 'Ana Paula', off: 'sex', double: 'qui' }] });
    expect(out.salvo).toBe(true);
    const es: E[] = (await agent.get(`/api/week/${MON}`)).body.schedule.entries;
    expect(daysOf(es, ids.m1)).not.toContain('2026-12-09');
    const ana = daysOf(es, ids.c1);
    expect(ana).not.toContain('2026-12-11');
    expect(ana.filter((d) => d === '2026-12-10')).toHaveLength(2);
    expect(out.vagas_sem_gente).toBe(0);
  });

  it('B) ajustar a semana já montada com ausência e sobra', async () => {
    await run({ reply: '', action: 'gerar', week: MON, pins: [], absences: [], sobras: [] });
    const before: E[] = (await agent.get(`/api/week/${MON}`)).body.schedule.entries;
    const who = before.find((e) => e.date === '2026-12-08')!.driverId!; // quem trabalha na terça
    const cob = before.find((e) => e.date === '2026-12-10')!.conductorId!;
    const name = (await agent.get('/api/catalog')).body.people;
    const nm = (id: number) => name.find((p: { id: number }) => p.id === id).name;
    const out = await run({ reply: '', action: 'ajustar', week: MON, pins: [],
      absences: [{ person: nm(who), days: ['ter'] }], sobras: [{ person: nm(cob), off: 'qui', double: 'qua' }] });
    expect(out.salvo).toBe(true);
    const es: E[] = (await agent.get(`/api/week/${MON}`)).body.schedule.entries;
    expect(daysOf(es, who)).not.toContain('2026-12-08');
    expect(daysOf(es, cob)).not.toContain('2026-12-10');
    expect(daysOf(es, cob).filter((d) => d === '2026-12-09')).toHaveLength(2);
    expect(es.every((e) => e.driverId != null && e.conductorId != null)).toBe(true);
  });

  it('C) fim de semana: dobra no sábado para folgar no domingo', async () => {
    const out = await run({ reply: '', action: 'nenhuma', week: MON, pins: [], absences: [], sobras: [{ person: 'Kamila Texeira', off: 'dom', double: 'sab' }] });
    expect(out).toBeTruthy();
    const g = await run({ sabado: '2026-12-12' }, 'gerar_fim_de_semana');
    expect(g.salvo).toBe(true);
    const es: E[] = (await agent.get('/api/weekend/2026-12-12')).body.schedule.entries;
    const k = daysOf(es, ids.c2);
    expect(k).not.toContain('2026-12-13');
    expect(k.filter((d) => d === '2026-12-12')).toHaveLength(2);
  });

  it('D) semana nova que repete a anterior: a sobra ainda dobra e a ausência sai', async () => {
    await run({ reply: '', action: 'gerar', week: '2026-11-30', pins: [], absences: [], sobras: [] });
    const out = await run({ reply: '', action: 'gerar', week: MON, pins: [],
      absences: [{ person: 'Renan Alves', days: ['seg', 'ter'] }], sobras: [{ person: 'Iuri Sousa', off: 'seg', double: 'sex' }] });
    expect(out.salvo).toBe(true);
    const es: E[] = (await agent.get(`/api/week/${MON}`)).body.schedule.entries;
    expect(daysOf(es, ids.m2).filter((d) => d <= '2026-12-08')).toEqual([]);
    const iuri = daysOf(es, ids.c3);
    expect(iuri).not.toContain('2026-12-07');
    expect(iuri.filter((d) => d === '2026-12-11')).toHaveLength(2);
    expect(es.every((e) => e.driverId != null && e.conductorId != null)).toBe(true);
  });

  it('E) fim de semana que repete o anterior: dobra no sábado e folga no domingo', async () => {
    await run({ sabado: '2026-12-05' }, 'gerar_fim_de_semana');
    await run({ reply: '', action: 'nenhuma', week: MON, pins: [], absences: [{ person: 'Paulo Souza', days: ['sab'] }], sobras: [{ person: 'Edna Aparecida', off: 'dom', double: 'sab' }] });
    const g = await run({ sabado: '2026-12-12' }, 'gerar_fim_de_semana');
    expect(g.salvo).toBe(true);
    const es: E[] = (await agent.get('/api/weekend/2026-12-12')).body.schedule.entries;
    expect(daysOf(es, ids.m4)).not.toContain('2026-12-12');
    const edna = daysOf(es, ids.c4);
    expect(edna).not.toContain('2026-12-13');
    expect(edna.filter((d) => d === '2026-12-12')).toHaveLength(2);
  });
});
