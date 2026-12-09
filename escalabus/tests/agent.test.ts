import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, prepareDatabase } from '../server/app';
import { openDatabase, type Database } from '../server/db';
import { chatAssistant } from '../server/agent';

const H = { 'X-Requested-With': 'EscalaBus' };
let db: Database;
let agent: ReturnType<typeof request.agent>;
const post = (url: string, body: unknown) => agent.post(url).set(H).send(body as object);

/** Cliente falso da OpenAI: devolve, em ordem, as respostas programadas e guarda o que recebeu. */
function fakeClient(script: ({ tools: { name: string; args: Record<string, unknown> }[] } | { text: string })[]) {
  const seen: { role: string; content?: unknown; name?: string }[][] = [];
  let i = 0;
  const client = {
    chat: { completions: { create: async (req: { messages: { role: string; content?: unknown }[] }) => {
      seen.push(JSON.parse(JSON.stringify(req.messages)));
      const step = script[i++] ?? { text: 'fim' };
      const message = 'text' in step
        ? { role: 'assistant', content: step.text, refusal: null }
        : { role: 'assistant', content: null, refusal: null, tool_calls: step.tools.map((t, k) => ({ id: `c${i}-${k}`, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args) } })) };
      return { choices: [{ message }] };
    } } },
  };
  return { client: client as never, seen };
}
const toolResults = (msgs: { role: string; content?: unknown }[]) => msgs.filter((m) => m.role === 'tool').map((m) => JSON.parse(String(m.content)));

describe('assistente em conversa (ferramentas)', () => {
  const ids: Record<string, number> = {};
  beforeEach(async () => {
    db = await openDatabase();
    const opts = { db, secureCookies: false, seedRealData: false, initialAdmin: { username: 'admin', password: 'senha-segura-123' } };
    await prepareDatabase(opts);
    agent = request.agent(createApp(opts));
    await agent.post('/api/auth/login').set(H).send({ username: 'admin', password: 'senha-segura-123' }).expect(200);
    for (const [k, name, role] of [['edson', 'Edson Teixeira', 'motorista'], ['m2', 'Renan Alves', 'motorista'], ['c1', 'Ana Paula', 'cobrador'], ['c2', 'Kamila Texeira', 'cobrador']] as const) {
      ids[k] = (await post('/api/people', { name, role, shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: true }).expect(201)).body.id;
    }
    const l = (await post('/api/lines', { code: '0.783', description: 'Sobradinho', active: true }).expect(201)).body.id;
    await post('/api/services', { weekday: 8, lineId: l, busId: null, startTime: '05:00', endTime: '11:00', shiftName: 'Manhã', active: true }).expect(201);
    const g = (await post('/api/week/generate', { monday: '2026-11-30' }).expect(200)).body;
    await post('/api/week', { monday: '2026-11-30', entries: g.entries }).expect(201);
  });

  it('consulta a pessoa e a escala dela antes de responder, e lembra da conversa', async () => {
    // o gerador escolhe entre os motoristas: usa quem ele escalou
    const week = (await agent.get('/api/week/2026-11-30')).body.schedule.entries;
    const driver = { id: week[0].driverId as number, name: week[0].driverName as string };
    const first = driver.name.split(' ')[0].toLowerCase();
    const { client, seen } = fakeClient([
      { tools: [{ name: 'buscar_pessoas', args: { nome: first } }] },
      { tools: [{ name: 'escala_da_pessoa', args: { pessoa_id: driver.id, de: '2026-11-30', ate: '2026-12-06' } }] },
      { text: 'O Edson trabalhou na linha 0.783.' },
    ]);
    const r = await db.tx('real', (q) => chatAssistant(q, 'admin', { monday: '2026-12-07', message: 'qual a escala do edson na semana passada?' }, { client }));
    expect(r.reply).toBe('O Edson trabalhou na linha 0.783.');
    expect(r.applied).toBeNull();
    const [found, escala] = toolResults(seen[2]);
    expect(found[0]).toMatchObject({ id: driver.id, funcao: 'motorista' });
    expect(found[0].nome.toUpperCase()).toBe(driver.name.toUpperCase());
    expect(escala.pessoa.toUpperCase()).toBe(driver.name.toUpperCase());
    expect(escala.servicos).toBeGreaterThan(0);
    expect(escala.lista[0]).toMatchObject({ linha: '0.783', horario: '05:00-11:00', funcao: 'motorista', origem: 'escala da semana' });

    // a próxima mensagem leva a conversa anterior junto
    const second = fakeClient([{ text: 'ok' }]);
    await db.tx('real', (q) => chatAssistant(q, 'admin', { monday: '2026-12-07', message: 'e a passada?' }, { client: second.client }));
    const hist = second.seen[0].map((m) => `${m.role}:${String(m.content)}`);
    expect(hist).toContain('user:qual a escala do edson na semana passada?');
    expect(hist).toContain('assistant:O Edson trabalhou na linha 0.783.');
    expect(hist.at(-1)).toBe('user:e a passada?');
  });

  it('responde dia, horas, livres, situação e linhas; erros de ferramenta voltam para a IA', async () => {
    const { client, seen } = fakeClient([
      { tools: [
        { name: 'escala_do_dia', args: { data: '2026-12-01', linha: '' } },
        { name: 'horas', args: { de: '2026-11-30', ate: '2026-12-06', pessoa_id: 0 } },
        { name: 'quem_esta_livre', args: { data: '2026-12-01', funcao: '' } },
        { name: 'situacao_das_escalas', args: { de: '2026-11-30', ate: '2026-12-06' } },
        { name: 'linhas_e_horarios', args: { linha: '.783' } },
        { name: 'escala_da_pessoa', args: { pessoa_id: 999999, de: '2026-11-30', ate: '2026-12-06' } },
      ] },
      { text: 'pronto' },
    ]);
    await db.tx('real', (q) => chatAssistant(q, 'admin', { monday: '2026-11-30', message: 'resumo' }, { client }));
    const [dia, horas, livres, situ, linha, erro] = toolResults(seen[1]);
    expect(dia.servicos).toBe(1);
    expect(dia.lista[0]).toMatchObject({ linha: '0.783', horario: '05:00-11:00' });
    expect(horas.pessoas).toBe(2);
    expect(horas.mais_horas[0].horas).toBe('30h00');
    expect(livres.livres).toBe(2);
    expect(situ.semanas[0]).toMatchObject({ status: 'rascunho', servicos: 5, vagas_vazias: 0 });
    expect(linha).toMatchObject({ linha: '0.783', itinerario: 'Sobradinho' });
    expect(erro.erro).toMatch(/não encontrada/);
  });

  it('registra ausência pela ferramenta de alteração e avisa a tela', async () => {
    const { client } = fakeClient([
      { tools: [{ name: 'alterar_escala_da_semana', args: { reply: '', action: 'nenhuma', week: '2026-11-30', pins: [], absences: [{ person: 'Kamila Texeira', days: ['qua'] }], sobras: [] } }] },
      { text: 'Registrei a ausência da Kamila na quarta.' },
    ]);
    const r = await db.tx('real', (q) => chatAssistant(q, 'admin', { monday: '2026-11-30', message: 'a kamila falta na quarta' }, { client }));
    expect(r.applied).toEqual({ ok: true });
    expect(r.open).toEqual({ to: '/ocorrencias', label: 'Faltas e sobras' });
    const occ = (await agent.get('/api/occurrences?from=2026-11-30&to=2026-12-06')).body;
    expect(occ).toHaveLength(1);
    expect(occ[0]).toMatchObject({ personId: ids.c2, kind: 'ausencia', dateFrom: '2026-12-02' });
  });

  it('gera o fim de semana pela data, abre a tela e recarrega; sem semana informada usa a atual', async () => {
    const l = (await agent.get('/api/catalog')).body.lines[0].id;
    for (const weekday of [6, 0]) await post('/api/services', { weekday, lineId: l, busId: null, startTime: '06:00', endTime: '12:00', shiftName: 'Manhã', active: true }).expect(201);
    const { client, seen } = fakeClient([
      { tools: [{ name: 'gerar_fim_de_semana', args: { sabado: '2026-12-13' } }] },
      { text: 'Gerei a escala do fim de semana 12/12 e 13/12.' },
    ]);
    const r = await db.tx('real', (q) => chatAssistant(q, 'admin', { message: 'gera a escala de sábado' }, { client }));
    expect(r.weekends).toEqual(['2026-12-12']);
    expect(r.open).toEqual({ to: '/escala?sabado=2026-12-12', label: 'Fim de semana 12/12 e 13/12' });
    const [out] = toolResults(seen[1]);
    expect(out).toMatchObject({ salvo: true, status: 'rascunho', servicos: 2, vagas_sem_gente: 0 });
    const wk = (await agent.get('/api/weekend/2026-12-12')).body;
    expect(wk.schedule.entries).toHaveLength(2);
    // o calendário vai nas instruções para a IA achar as datas
    const sys = String(seen[0][0].content);
    expect(sys).toMatch(/esta semana: seg \d\d\/\d\d\/\d{4}/);
    expect(sys).toMatch(/próxima semana: .*sabado=\d{4}-\d\d-\d\d/);

    // gerar de novo substitui o rascunho; abrir_tela leva para outras telas
    const again = fakeClient([{ tools: [{ name: 'gerar_fim_de_semana', args: { sabado: '2026-12-12' } }, { name: 'abrir_tela', args: { tela: 'linhas', data: '' } }] }, { text: 'ok' }]);
    const r2 = await db.tx('real', (q) => chatAssistant(q, 'admin', { message: 'de novo e abre as linhas' }, { client: again.client }));
    expect(toolResults(again.seen[1])[0]).toMatchObject({ salvo: true, servicos: 2 });
    expect(r2.open).toEqual({ to: '/linhas', label: 'Linhas' });
    expect(toolResults(again.seen[1])[1]).toMatchObject({ ok: true });
  });

  it('alterar a semana abre a escala daquela semana', async () => {
    const { client } = fakeClient([
      { tools: [{ name: 'alterar_escala_da_semana', args: { reply: '', action: 'gerar', week: '2026-12-07', pins: [], absences: [], sobras: [] } }] },
      { text: 'Montei a semana de 07/12.' },
    ]);
    const r = await db.tx('real', (q) => chatAssistant(q, 'admin', { message: 'monta a semana que vem' }, { client }));
    expect(r.weeks).toEqual(['2026-12-07']);
    expect(r.open).toEqual({ to: '/semana?semana=2026-12-07', label: 'Escala da semana 07/12 a 11/12' });
    expect((await agent.get('/api/week/2026-12-07')).body.schedule.entries.length).toBeGreaterThan(0);
  });
});
