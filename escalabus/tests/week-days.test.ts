import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase, type Database } from '../server/db';
import { chatAssistant } from '../server/agent';

const H = { 'X-Requested-With': 'EscalaBus' };
let db: Database;
let agent: ReturnType<typeof request.agent>;
const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);
type E = { id: string; date: string; startTime: string; driverId: number | null; driverName: string; conductorId: number | null };
const ids: number[] = [];
const MON = '2026-12-07', THU = '2026-12-10', FRI = '2026-12-11';
const sig = (es: E[], days: string[]) => es.filter((e) => days.includes(e.date)).map((e) => `${e.date}|${e.startTime}|${e.driverId}|${e.conductorId}`).sort();

describe('gerar só alguns dias da semana', () => {
  beforeEach(async () => {
    db = await openDatabase();
    const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    agent = request.agent(createApp(opts));
    await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    ids.length = 0;
    for (const [n, r] of [['Edson Texeira', 'motorista'], ['Renan Alves', 'motorista'], ['Paulo Souza', 'motorista'], ['Ana Paula', 'cobrador'], ['Iuri Sousa', 'cobrador'], ['Edna Aparecida', 'cobrador']] as const) {
      ids.push((await post('/api/people', { name: n, role: r, shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: true }).expect(201)).body.id);
    }
    const l = (await post('/api/lines', { code: '0.783', description: null, active: true }).expect(201)).body.id;
    for (const [s, e] of [['05:00', '11:00'], ['12:00', '18:00']]) await post('/api/services', { weekday: 8, lineId: l, busId: null, startTime: s, endTime: e, shiftName: 'Geral', active: true }).expect(201);
    const g = (await post('/api/week/generate', { monday: MON }).expect(200)).body;
    await post('/api/week', { monday: MON, entries: g.entries }).expect(201);
  });

  it('atestado na quinta e sexta: só esses dias mudam e a falta é coberta', async () => {
    const saved: E[] = (await agent.get(`/api/week/${MON}`)).body.schedule.entries;
    const who = saved.find((e) => e.date === THU)!.driverId!;
    await post('/api/occurrences', { personId: who, kind: 'ausencia', dateFrom: THU, dateTo: FRI, note: 'atestado' }).expect(201);
    const r = (await post('/api/week/generate', { monday: MON, days: [THU, FRI] }).expect(200)).body;
    expect(r.days).toEqual([THU, FRI]);
    const mw = [MON, '2026-12-08', '2026-12-09'];
    expect(sig(r.entries, mw)).toEqual(sig(saved, mw)); // segunda a quarta iguais
    expect(r.entries.some((e: E) => (e.date === THU || e.date === FRI) && e.driverId === who)).toBe(false);
    expect(r.unfilled).toBe(0);
    expect(r.changed).toBe(2); // a vaga dele na quinta e na sexta
    // quem já estava nos outros serviços de quinta e sexta continua
    const others = (es: E[]) => es.filter((e) => (e.date === THU || e.date === FRI) && e.driverId !== who).map((e) => `${e.date}|${e.startTime}|${e.conductorId}`).sort();
    expect(others(r.entries).length).toBeGreaterThan(0);
    const sch = (await agent.get(`/api/week/${MON}`)).body.schedule;
    await agent.put(`/api/week/${sch.id}`).set(H).send({ entries: r.entries, notes: null, version: sch.version }).expect(200);
    const after: E[] = (await agent.get(`/api/week/${MON}`)).body.schedule.entries;
    expect(after.some((e) => (e.date === THU || e.date === FRI) && e.driverId === who)).toBe(false);
  });

  it('parte do que está na tela (alterações não salvas nos outros dias ficam)', async () => {
    const saved: E[] = (await agent.get(`/api/week/${MON}`)).body.schedule.entries;
    // na tela, a gestora trocou o motorista de segunda (sem salvar)
    const mon = saved.find((e) => e.date === MON)!;
    const other = ids.slice(0, 3).find((id) => !saved.some((e) => e.date === MON && e.driverId === id)) ?? ids[2];
    const screen = saved.map((e) => (e.id === mon.id ? { ...e, driverId: other, driverName: '' } : e));
    const r = (await post('/api/week/generate', { monday: MON, days: [FRI], entries: screen }).expect(200)).body;
    expect(r.entries.find((e: E) => e.id === mon.id).driverId).toBe(other);
    await post('/api/week/generate', { monday: MON, days: ['2026-12-20'] }).expect(400); // dia fora da semana
  });

  it('pelo assistente: registra o atestado e refaz só quinta e sexta', async () => {
    const saved: E[] = (await agent.get(`/api/week/${MON}`)).body.schedule.entries;
    const who = saved.find((e) => e.date === THU)!;
    const name = (await agent.get('/api/catalog')).body.people.find((p: { id: number }) => p.id === who.driverId).name;
    let k = 0;
    const steps = [
      [{ name: 'alterar_escala_da_semana', args: { reply: '', action: 'nenhuma', week: MON, pins: [], absences: [{ person: name, days: ['qui', 'sex'] }], sobras: [] } }],
      [{ name: 'gerar_dias_da_semana', args: { dias: [THU, FRI] } }],
    ];
    const client = { chat: { completions: { create: async () => {
      const st = steps[k++];
      return { choices: [{ message: st ? { role: 'assistant', content: null, tool_calls: st.map((t, j) => ({ id: `c${k}${j}`, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args) } })) } : { role: 'assistant', content: 'Pronto.' } }] };
    } } } } as never;
    const r = await db.tx('real', (q) => chatAssistant(q, 'admin', { message: `${name} pegou atestado quinta e sexta, cobre a falta` }, { client }));
    expect(r.open).toEqual({ to: `/semana?semana=${MON}`, label: 'Escala da semana 07/12 a 11/12' });
    const after: E[] = (await agent.get(`/api/week/${MON}`)).body.schedule.entries;
    expect(after.some((e) => (e.date === THU || e.date === FRI) && e.driverId === who.driverId)).toBe(false);
    expect(sig(after, [MON, '2026-12-08', '2026-12-09'])).toEqual(sig(saved, [MON, '2026-12-08', '2026-12-09']));
  });
});
