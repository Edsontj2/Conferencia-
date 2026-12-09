import OpenAI from 'openai';
import type { Express, Request } from 'express';
import { z } from 'zod';
import type { Database, Mode, Q } from './db.js';
import { nowIso } from './db.js';
import { HttpError } from './schedules.js';
import * as repo from './repo.js';
import { buildWeek, openWeek, saveWeek } from './week.js';
import { matchPerson } from '../shared/extras.js';
import { addDays, dayLabel, fmtDate, isValidDate, isValidHM, todayLocal, weekdayOf } from '../shared/time.js';
import { mondayOf, validateWeek, weekDates, quinzenaOn } from '../shared/week.js';
import { addOccurrence } from './occurrences.js';
import { SERVICE_DAY_LABEL, type Person, type WeekPin } from '../shared/types.js';
import { sendPendingPush } from './push.js';
import { chatAssistant } from './agent.js';

/**
 * Assistente de escalas (OpenAI). Recebe pedidos em português ("monte a escala desta semana;
 * o João entra às 6h no .6") e devolve um plano estruturado, que o sistema aplica com as regras.
 * A IA não escreve a escala direto: ela só diz QUEM fixar ONDE e QUEM não pode trabalhar; o gerador faz o resto.
 */
export const assistantEnabled = () => Boolean(process.env.OPENAI_API_KEY);
export const DEFAULT_AI_MODEL = 'gpt-5.4-mini';

const DAYS = ['seg', 'ter', 'qua', 'qui', 'sex'] as const;
const DAYS7 = [...DAYS, 'sab', 'dom'] as const;
export const Plan = {
  type: 'object', additionalProperties: false,
  required: ['reply', 'action', 'week', 'pins', 'absences', 'sobras'],
  properties: {
    reply: { type: 'string', description: 'Resposta curta em português para a gestora: o que será feito e dúvidas, se houver.' },
    action: { type: 'string', enum: ['gerar', 'ajustar', 'nenhuma'], description: 'gerar = montar a semana do zero; ajustar = mudar só o pedido na escala existente; nenhuma = só responder.' },
    week: { type: 'string', description: 'Segunda-feira da semana pedida (AAAA-MM-DD). Vazio = a semana aberta na tela.' },
    pins: {
      type: 'array', description: 'Fixações pedidas: pessoa X trabalha na linha/horário Y nos dias Z (vale mesmo fora do turno dela).',
      items: {
        type: 'object', additionalProperties: false, required: ['person', 'role', 'days', 'line', 'start', 'end', 'serviceId'],
        properties: {
          person: { type: 'string', description: 'Nome como o usuário escreveu.' },
          role: { type: 'string', enum: ['motorista', 'cobrador', ''] },
          days: { type: 'array', items: { type: 'string', enum: [...DAYS] }, description: 'Dias da semana; vazio = todos (seg a sex).' },
          line: { type: 'string', description: 'Código da linha como escrito (ex.: ".6", "141.6", "0.783"); vazio se não informado.' },
          start: { type: 'string', description: 'Horário de entrada HH:MM; vazio se não informado.' },
          end: { type: 'string', description: 'Horário de saída/rendição HH:MM; vazio se não informado.' },
          serviceId: { type: 'integer', description: 'Id do serviço da lista, se identificado com certeza; 0 se não.' },
        },
      },
    },
    absences: {
      type: 'array', description: 'Pessoas que NÃO podem trabalhar (folga extra, férias, atestado) nos dias indicados.',
      items: {
        type: 'object', additionalProperties: false, required: ['person', 'days'],
        properties: { person: { type: 'string' }, days: { type: 'array', items: { type: 'string', enum: [...DAYS7] } } },
      },
    },
    sobras: {
      type: 'array', description: 'Sobra: a pessoa não trabalha num dia (off) e dobra em outro (double), fazendo dois serviços. Ex.: "fulano dobra no sábado para folgar no domingo".',
      items: {
        type: 'object', additionalProperties: false, required: ['person', 'off', 'double'],
        properties: { person: { type: 'string' }, off: { type: 'string', enum: [...DAYS7] }, double: { type: 'string', enum: [...DAYS7] } },
      },
    },
  },
} as const;

export interface PlanOut {
  reply: string; action: 'gerar' | 'ajustar' | 'nenhuma'; week: string;
  pins: { person: string; role: string; days: string[]; line: string; start: string; end: string; serviceId: number }[];
  absences: { person: string; days: string[] }[];
  sobras: { person: string; off: string; double: string }[];
}

async function context(q: Q, monday: string) {
  const people = (await repo.listPeople(q)).filter((p) => p.active);
  const services = (await repo.listServices(q)).filter((s) => s.active && s.weekday !== 0 && s.weekday !== 6);
  const lines = new Map((await repo.listLines(q)).map((l) => [l.id, l.code]));
  const settings = await repo.getSettings(q);
  const current = await openWeek(q, monday);
  const fmtP = (p: Person) => `${p.id};${p.name};${p.role};${p.shiftName};folga:${(p.daysOff ?? []).map((d) => SERVICE_DAY_LABEL[d].slice(0, 3)).join('/') || '-'}${quinzenaOn(p, monday) ? ';quinzena' : ''}`;
  const fmtS = (s: (typeof services)[number]) => `${s.id};${SERVICE_DAY_LABEL[s.weekday]};nº${s.code || '-'};linha ${lines.get(s.lineId) ?? '?'};${s.startTime}-${s.endTime};${s.shiftName}`;
  const text = [
    `Semana aberta na tela: segunda ${monday} (${weekDates(monday).map((d) => `${dayLabel(d).slice(0, 3).toLowerCase()} ${fmtDate(d)}`).join(', ')}). Hoje: ${todayLocal()}.`,
    `Regime: ${settings.regime ?? '6x1'}. Jornada de referência: ${settings.dailyHours ?? 6}h por dia.`,
    current ? `Já existe escala desta semana (${current.status}) com ${current.entries.length} serviços.` : 'Ainda não existe escala desta semana.',
    settings.aiRules ? `Instruções permanentes da empresa:\n${settings.aiRules}` : '',
    `PESSOAS (id;nome;função;turno;folgas fixas):\n${people.map(fmtP).join('\n')}`,
    `SERVIÇOS DE DIAS ÚTEIS (id;dia;número;linha;horário;turno):\n${services.map(fmtS).join('\n') || '(nenhum cadastrado)'}`,
  ].filter(Boolean).join('\n\n');
  return { text, people, settings, current };
}

const SYSTEM = `Você é o assistente de escalas de uma empresa de ônibus do DF. Converta o pedido da gestora num plano estruturado.
- "Monte a escala desta semana" = action "gerar". Mudanças pontuais numa escala existente ("troque", "coloque", "tire") = "ajustar". Perguntas = "nenhuma".
- Quando ela disser que alguém trabalha num horário/linha (ex.: "o fulano entra às 6 da manhã no .6"), crie um pin com o nome, a linha e o horário exatamente como pedido, mesmo que a pessoa seja de outro turno: o sistema aceita.
- Linhas podem ser citadas só pelo final (".6" = linha terminada em .6). Horários sempre HH:MM (6 da manhã = 06:00; 2 da tarde = 14:00).
- Sem dia informado = todos os dias (deixe days vazio). Folga/férias/atestado/falta = absences.
- Sobra = a pessoa falta num dia e dobra (faz dois serviços) em outro, ou troca o domingo pelo sábado dobrando no sábado: use sobras (off = dia que não trabalha, double = dia que dobra).
- Ausências e sobras ficam registradas e valem para a escala da semana e a do fim de semana.
- Não invente pessoas, linhas ou horários que não foram pedidos. Responda em português, curto.`;

export async function runAssistant(q: Q, user: string, input: { monday: string; message: string; source?: string }) {
  if (!assistantEnabled()) throw new HttpError(400, 'Assistente não configurado: falta a chave OPENAI_API_KEY no servidor (Vercel → Settings → Environment Variables).');
  const ctx = await context(q, input.monday);
  const client = new OpenAI({ timeout: 50_000, maxRetries: 0 });
  let plan: PlanOut;
  try {
    const r = await client.chat.completions.create({
      model: ctx.settings.aiModel || DEFAULT_AI_MODEL,
      messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: `${ctx.text}\n\nPEDIDO:\n${input.message}` }],
      response_format: { type: 'json_schema', json_schema: { name: 'plano_escala', strict: true, schema: Plan as unknown as Record<string, unknown> } },
    });
    const msg = r.choices[0]?.message;
    if (msg?.refusal) throw new HttpError(422, `O assistente recusou: ${msg.refusal}`);
    plan = JSON.parse(msg?.content ?? '{}') as PlanOut;
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e instanceof OpenAI.AuthenticationError) throw new HttpError(502, 'Chave OPENAI_API_KEY inválida.');
    if (e instanceof OpenAI.RateLimitError) throw new HttpError(503, 'Limite da OpenAI atingido (créditos ou muitas chamadas). Tente mais tarde.');
    if (e instanceof OpenAI.NotFoundError) throw new HttpError(502, `Modelo "${ctx.settings.aiModel}" não disponível na sua conta OpenAI. Troque em Configurações.`);
    if (e instanceof OpenAI.APIConnectionTimeoutError) throw new HttpError(504, 'O assistente demorou demais. Tente um pedido mais curto.');
    if (e instanceof OpenAI.APIError) throw new HttpError(502, `Falha no assistente (${e.status ?? 'rede'}).`);
    throw e;
  }

  const out = await applyPlan(q, user, plan, { monday: input.monday, people: ctx.people, source: input.source });
  await q('INSERT INTO assistant_log (at, username, monday, prompt, reply, ok) VALUES (?, ?, ?, ?, ?, 1)', [nowIso(), user, out.monday, input.message, out.reply]);
  return out;
}

/**
 * Aplica um plano (fixações, ausências, sobras e montar/ajustar a semana) com as regras do sistema.
 * Usado pelo pedido único (escala automática) e pela ferramenta do assistente em conversa.
 */
export async function applyPlan(q: Q, user: string, plan: PlanOut, opts: { monday: string; people?: Person[]; source?: string }) {
  const people = opts.people ?? (await repo.listPeople(q)).filter((p) => p.active);
  const ctx = { people };
  const input = { source: opts.source };
  const monday = plan.week && isValidDate(plan.week) ? mondayOf(plan.week) : opts.monday;
  const dates = weekDates(monday);
  const daysToDates = (ds: string[]) => (ds.length ? ds.map((d) => dates[DAYS.indexOf(d as (typeof DAYS)[number])]).filter(Boolean) : dates);
  const notes: string[] = [];
  const findPerson = (name: string, role?: string) => {
    const r = role === 'motorista' || role === 'cobrador' ? role : undefined;
    const id = matchPerson(name, ctx.people, r ?? 'motorista') ?? (r ? null : matchPerson(name, ctx.people, 'cobrador'));
    if (id == null) notes.push(`Não achei "${name}" no cadastro.`);
    return id;
  };
  const pins: WeekPin[] = [];
  for (const p of plan.pins) {
    const id = findPerson(p.person, p.role);
    if (id == null) continue;
    pins.push({
      personId: id, dates: daysToDates(p.days), serviceId: p.serviceId > 0 ? p.serviceId : null,
      lineCode: p.line || undefined, startTime: isValidHM(p.start) ? p.start : undefined, endTime: isValidHM(p.end) ? p.end : undefined,
    });
  }
  // ausências e sobras ficam registradas (valem para a semana e o fim de semana, e para gerar de novo)
  const date7 = (d: string) => addDays(monday, DAYS7.indexOf(d as (typeof DAYS7)[number]));
  let absences = 0;
  const nameOf = (id: number) => ctx.people.find((p) => p.id === id)?.name ?? `#${id}`;
  // nada duplicado: registro igual não é gravado de novo; conflito vira aviso na resposta (sem derrubar o resto do pedido)
  const record = async (o: Parameters<typeof addOccurrence>[2]) => {
    try { return await addOccurrence(q, user, o); } catch (e) {
      if (e instanceof HttpError && e.status === 409) { notes.push(e.message); return null; }
      throw e;
    }
  };
  // sobras primeiro: uma ausência no mesmo dia de folga já fica coberta pela sobra
  for (const sb of plan.sobras ?? []) {
    const id = findPerson(sb.person);
    if (id == null || sb.off === sb.double) continue;
    const r = await record({ personId: id, kind: 'sobra', dateFrom: date7(sb.off), dateTo: date7(sb.off), doubleDate: date7(sb.double), note: 'pedido ao assistente' });
    if (r) notes.push(`Sobra ${r.duplicate ? 'já estava registrada' : 'registrada'}: ${nameOf(id)} folga ${dayLabel(date7(sb.off)).toLowerCase()} e dobra ${dayLabel(date7(sb.double)).toLowerCase()}.`);
  }
  for (const a of plan.absences) {
    const id = findPerson(a.person);
    if (id == null) continue;
    const ds = a.days.length ? a.days.map(date7) : dates;
    let fresh = 0; let dup = 0;
    for (const d of [...new Set(ds)]) {
      const r = await record({ personId: id, kind: 'ausencia', dateFrom: d, dateTo: d, doubleDate: null, note: 'pedido ao assistente' });
      if (r?.duplicate) dup++; else if (r) fresh++;
    }
    if (fresh) absences++;
    else if (dup) notes.push(`Ausência de ${nameOf(id)} já estava registrada.`);
  }

  let applied: { scheduleId: number; unfilled: number; pinProblems: string[]; errors: number } | null = null;
  if (plan.action !== 'nenhuma') {
    const existing = await openWeek(q, monday);
    if (existing?.status === 'confirmada') {
      notes.push('A escala desta semana já está confirmada: reabra-a para o assistente alterar.');
    } else {
      const adjust = plan.action === 'ajustar' && !!existing;
      const g = await buildWeek(q, monday, { pins, keepAssigned: adjust, slots: adjust ? existing!.entries : undefined });
      const wctx = g.ctx;
      const saved = await saveWeek(q, user, { monday, entries: g.entries, id: existing?.id ?? null, source: input.source ?? 'assistente', notes: existing?.notes ?? null });
      const issues = validateWeek(saved.entries, wctx);
      applied = { scheduleId: saved.id, unfilled: g.unfilled, pinProblems: g.pinProblems, errors: issues.filter((i) => i.severity === 'error').length };
    }
  }
  const reply = [plan.reply, ...notes, ...(applied?.pinProblems ?? []),
    applied ? `Escala ${plan.action === 'ajustar' ? 'ajustada' : 'montada'} e salva como rascunho${applied.unfilled ? ` — ${applied.unfilled} vaga(s) ficaram sem gente disponível` : ''}${applied.errors ? ` — ${applied.errors} problema(s) para revisar` : ''}.` : '',
  ].filter(Boolean).join('\n');
  return { reply, monday, action: plan.action, applied, pins: pins.length, absences };
}

/** Escala automática de segunda-feira: com o assistente (instruções permanentes) ou só com as regras. */
export async function autoWeekly(q: Q, monday: string) {
  const settings = await repo.getSettings(q);
  if (!settings.autoWeekly) return { skipped: 'desligado nas configurações' };
  if (await openWeek(q, monday)) return { skipped: 'a semana já tem escala' };
  if (assistantEnabled() && settings.aiRules?.trim()) {
    const r = await runAssistant(q, 'automático', { monday, message: `Monte a escala desta semana seguindo as instruções permanentes.`, source: 'automatico' });
    return { done: 'assistente', ...r };
  }
  const g = await buildWeek(q, monday);
  const s = await saveWeek(q, 'automático', { monday, entries: g.entries, source: 'automatico' });
  return { done: 'regras', scheduleId: s.id, unfilled: g.unfilled };
}

export function registerAssistantRoutes(app: Express, db: Database, modeOf: (req: Request) => Mode, userOf: (req: Request) => string,
  parse: <T>(s: z.ZodType<T>, d: unknown) => T) {
  app.get('/api/assistant', async (req, res) => {
    const log = await db.tx(modeOf(req), (q) => q('SELECT at, username, monday, prompt, reply FROM assistant_log ORDER BY id DESC LIMIT 30'));
    res.json({ enabled: assistantEnabled(), log });
  });
  app.post('/api/assistant', async (req, res) => {
    const b = parse(z.object({ monday: z.string().refine((d) => isValidDate(d) && weekdayOf(d) === 1).optional(), message: z.string().trim().min(3).max(4000) }), req.body);
    res.json(await db.tx(modeOf(req), (q) => chatAssistant(q, userOf(req), b)));
  });
}

/** Rotina agendada (Vercel Cron, todo dia 06:00 de Brasília). Protegida por CRON_SECRET. */
export function registerCronRoutes(app: Express, db: Database) {
  app.get('/api/cron/weekly', async (req, res) => {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.get('authorization') !== `Bearer ${secret}`) { res.status(401).json({ error: 'Não autorizado.' }); return; }
    const today = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10); // horário de Brasília
    // roda todo dia: mantém o banco do Supabase ativo (o plano gratuito pausa após 7 dias sem uso);
    // a escala automática só é montada na segunda-feira
    const out = await db.tx('real', async (q) => {
      await q('SELECT COUNT(*) FROM people');
      return weekdayOf(today) === 1 ? autoWeekly(q, mondayOf(today)) : { ok: true, keepalive: today };
    });
    // avisos do dia por push (com o app fechado)
    const push = await sendPendingPush(db).catch((e) => ({ error: (e as Error).message }));
    res.json({ ...out, push });
  });
}
