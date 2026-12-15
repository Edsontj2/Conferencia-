import OpenAI from 'openai';
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';
import type { Q } from './db.js';
import { nowIso } from './db.js';
import { createSchedule, generate as generateWeekend, HttpError, updateSchedule } from './schedules.js';
import * as repo from './repo.js';
import { listOccurrences } from './occurrences.js';
import { applyPlan, assistantEnabled, DEFAULT_AI_MODEL, Plan, type PlanOut } from './assistant.js';
import { openWeek, proposeWeekDays, saveWeek } from './week.js';
import { nameTokens, tokenMatch } from '../shared/names.js';
import { addDays, dayLabel, fmtDate, isValidDate, serviceMinutes, todayLocal, weekendSaturdayOf } from '../shared/time.js';
import { hoursByPerson, mondayOf, quinzenaOn, regimeOff, rotationOffDays } from '../shared/week.js';
import { ensureRotation } from './rotation.js';
import { SERVICE_DAY_LABEL, type Person } from '../shared/types.js';
import { onVacation } from '../shared/occurrences.js';

/**
 * Assistente em conversa (OpenAI com ferramentas): consulta os dados do sistema antes de responder
 * (escalas, horas, faltas, linhas, quem está livre) e altera a escala da semana quando pedido.
 * A IA nunca escreve no banco direto: as alterações passam por applyPlan, com as mesmas regras do gerador.
 */

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? '' : String(v));
const num = (v: unknown) => (v == null ? null : Number(v));
const dia = (d: string) => `${dayLabel(d).slice(0, 3).toLowerCase()} ${fmtDate(d)}`;
const hm = (min: number) => `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`;
const sameName = (a: string, b: string) => { const x = nameTokens(a).join(' '); return x !== '' && x === nameTokens(b).join(' '); };
const MAX_ROWS = 150;

/** Todas as escalas (semana, fim de semana e importadas publicadas ou não) num período, num formato só. */
interface Work { date: string; origem: string; status: string; linha: string; carro: string; inicio: string; fim: string; motoristaId: number | null; motorista: string; cobradorId: number | null; cobrador: string }
async function workBetween(q: Q, from: string, to: string): Promise<Work[]> {
  const week = await q<Row>(`SELECT e.*, s.status FROM week_entries e JOIN week_schedules s ON s.id = e.schedule_id
    WHERE s.status <> 'cancelada' AND e.date BETWEEN ? AND ? ORDER BY e.date, e.start_time`, [from, to]);
  const wknd = await q<Row>(`SELECT e.*, s.status FROM schedule_entries e JOIN schedules s ON s.id = e.schedule_id
    WHERE s.status <> 'cancelada' AND e.date BETWEEN ? AND ? ORDER BY e.date, e.start_time`, [from, to]);
  const extra = await q<Row>(`SELECT r.*, s.date, s.title, s.status FROM extra_rows r JOIN extra_schedules s ON s.id = r.schedule_id
    WHERE s.date BETWEEN ? AND ? ORDER BY s.date, r.position`, [from, to]);
  const out: Work[] = [
    ...week.map((r) => ({ date: str(r.date), origem: 'escala da semana', status: str(r.status), linha: str(r.line_code), carro: str(r.bus_fleet), inicio: str(r.start_time), fim: str(r.end_time),
      motoristaId: num(r.driver_id), motorista: str(r.driver_name), cobradorId: num(r.conductor_id), cobrador: str(r.conductor_name) })),
    ...wknd.map((r) => ({ date: str(r.date), origem: 'escala do fim de semana', status: str(r.status), linha: str(r.line_code), carro: str(r.bus_fleet), inicio: str(r.start_time), fim: str(r.end_time),
      motoristaId: num(r.driver_id), motorista: str(r.driver_name), cobradorId: num(r.conductor_id), cobrador: str(r.conductor_name) })),
    ...extra.map((r) => ({ date: str(r.date), origem: `escala importada "${str(r.title)}"`, status: str(r.status), linha: str(r.line), carro: str(r.bus), inicio: str(r.start_time), fim: str(r.end_time),
      motoristaId: num(r.driver_id), motorista: str(r.driver_name), cobradorId: num(r.conductor_id), cobrador: str(r.conductor_name) })),
  ];
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.inicio.localeCompare(b.inicio));
}
const roleIn = (w: Work, p: Person): 'motorista' | 'cobrador' | null =>
  w.motoristaId === p.id || (w.motoristaId == null && sameName(w.motorista, p.name)) ? 'motorista'
    : w.cobradorId === p.id || (w.cobradorId == null && sameName(w.cobrador, p.name)) ? 'cobrador' : null;

function findPeople(people: Person[], nome: string) {
  const typed = nameTokens(nome);
  if (!typed.length) return [];
  const scored = people.map((p) => {
    const pt = nameTokens(p.name);
    const hits = typed.filter((t) => pt.some((x) => tokenMatch(t, x))).length;
    return { p, hits, exact: pt.join(' ') === typed.join(' ') };
  }).filter((x) => x.hits === typed.length);
  return scored.sort((a, b) => Number(b.exact) - Number(a.exact) || a.p.name.localeCompare(b.p.name)).map((x) => x.p);
}
const personInfo = (p: Person, monday: string) => ({
  id: p.id, nome: p.name, funcao: p.role, cargo: p.cargo || undefined, turno: p.shiftName, disponivel: `${p.availStart}-${p.availEnd}`, ativo: p.active,
  folgas_fixas: (p.daysOff ?? []).map((d) => SERVICE_DAY_LABEL[d]).join(', ') || 'nenhuma (no 5x2 entra no rodízio sorteado)',
  rodizio_5x2_desta_semana: (p.daysOff ?? []).length ? undefined : rotationOffDays(p.id, monday).map(dia).join(', '),
  quinzena: quinzenaOn(p, monday) ? `sim${p.quinzenaUntil ? ` até ${fmtDate(p.quinzenaUntil)}` : ''}` : 'não',
  folguista: p.folguista ? 'sim (cobre as vagas que sobram)' : 'não',
  ferias: p.feriasDe && p.feriasAte ? `de ${fmtDate(p.feriasDe)} a ${fmtDate(p.feriasAte)}` : 'nenhuma marcada',
});

const period = (a: { de?: string; ate?: string }, fallbackDays = 6) => {
  const de = a.de && isValidDate(a.de) ? a.de : mondayOf(todayLocal());
  const ate = a.ate && isValidDate(a.ate) ? a.ate : addDays(de, fallbackDays);
  if (ate < de) throw new HttpError(400, 'Período inválido.');
  return { de, ate: ate > addDays(de, 92) ? addDays(de, 92) : ate };
};

const obj = (properties: Record<string, unknown>, required: string[] = Object.keys(properties)) =>
  ({ type: 'object', additionalProperties: false, properties, required });
const S = (description: string) => ({ type: 'string', description });
// montado na hora do uso: assistant.ts e agent.ts se importam, e Plan só existe depois de assistant.ts carregar
const tools = (): ChatCompletionTool[] => [
  { type: 'function', function: { name: 'buscar_pessoas', description: 'Procura pessoas no cadastro pelo nome (pode ser só o primeiro nome). Devolve id, função, turno, folgas fixas e quinzena.', parameters: obj({ nome: S('Nome ou parte do nome.') }) } },
  { type: 'function', function: { name: 'escala_da_pessoa', description: 'Serviços de uma pessoa num período, juntando escala da semana, do fim de semana e escalas importadas. Use para "qual a escala de fulano", "a passada", "quando ele trabalhou".', parameters: obj({ pessoa_id: { type: 'integer' }, de: S('AAAA-MM-DD'), ate: S('AAAA-MM-DD') }) } },
  { type: 'function', function: { name: 'escala_do_dia', description: 'Todos os serviços de uma data (linha, carro, horário, motorista, cobrador). Filtro opcional por linha.', parameters: obj({ data: S('AAAA-MM-DD'), linha: S('Código da linha ou vazio para todas.') }) } },
  { type: 'function', function: { name: 'horas', description: 'Horas trabalhadas e hora extra por pessoa num período (escalas da semana e do fim de semana). pessoa_id 0 = equipe toda (as que mais trabalharam).', parameters: obj({ de: S('AAAA-MM-DD'), ate: S('AAAA-MM-DD'), pessoa_id: { type: 'integer' } }) } },
  { type: 'function', function: { name: 'faltas_e_sobras', description: 'Ausências (faltas, atestados, férias) e sobras registradas num período. pessoa_id 0 = todas.', parameters: obj({ de: S('AAAA-MM-DD'), ate: S('AAAA-MM-DD'), pessoa_id: { type: 'integer' } }) } },
  { type: 'function', function: { name: 'quem_esta_livre', description: 'Pessoas ativas sem serviço e sem ausência numa data (para cobrir faltas). funcao vazia = todas.', parameters: obj({ data: S('AAAA-MM-DD'), funcao: { type: 'string', enum: ['motorista', 'cobrador', ''] } }) } },
  { type: 'function', function: { name: 'situacao_das_escalas', description: 'Quais escalas existem num período (semana e fim de semana): status, quantidade de serviços e vagas vazias.', parameters: obj({ de: S('AAAA-MM-DD'), ate: S('AAAA-MM-DD') }) } },
  { type: 'function', function: { name: 'linhas_e_horarios', description: 'Linhas cadastradas e, se informada uma linha, os horários de partida por tipo de dia.', parameters: obj({ linha: S('Código da linha ou vazio para listar todas.') }) } },
  {
    type: 'function', function: {
      name: 'alterar_escala_da_semana',
      description: 'ALTERA dados: monta/ajusta a escala da semana (seg a sex) e registra ausências e sobras, salvando como rascunho. Use só quando a gestora pedir uma mudança. action "nenhuma" registra só ausências/sobras. Sempre preencha week com a segunda-feira da semana de que ela está falando (veja o calendário).',
      parameters: { ...(Plan as unknown as Record<string, unknown>), properties: { ...(Plan.properties as unknown as Record<string, unknown>), reply: S('Resumo curto do que será feito.'), week: S('Segunda-feira (AAAA-MM-DD) da semana pedida, pelo calendário.') } },
    },
  },
  {
    type: 'function', function: {
      name: 'gerar_fim_de_semana',
      description: 'ALTERA dados: gera a escala de sábado e domingo com as regras (repete o fim de semana anterior, respeita folgas, faltas e sobras) e salva como rascunho. Use quando pedirem a escala do fim de semana. Não mexe em escala já confirmada.',
      parameters: obj({ sabado: S('Sábado (AAAA-MM-DD) do fim de semana pedido, pelo calendário. Domingo também é aceito.') }),
    },
  },
  {
    type: 'function', function: {
      name: 'gerar_dias_da_semana',
      description: 'ALTERA dados: refaz só alguns dias da escala da semana (ex.: quinta e sexta, quando alguém pegou atestado), sem mexer nos outros. Mantém quem já está, tira quem tem falta/sobra/férias e cobre as vagas; salva como rascunho. Registre a falta antes com alterar_escala_da_semana (action "nenhuma").',
      parameters: obj({ dias: { type: 'array', items: { type: 'string', description: 'AAAA-MM-DD (segunda a sexta da mesma semana)' } } }),
    },
  },
  {
    type: 'function', function: {
      name: 'abrir_tela',
      description: 'Abre uma tela do sistema para a gestora (ex.: "abre o fim de semana", "me mostra as linhas", "vai para faltas"). Para semana e fim de semana, informe a data. Depois de gerar ou alterar escalas a tela já abre sozinha.',
      parameters: obj({ tela: { type: 'string', enum: Object.keys(SCREENS) }, data: S('AAAA-MM-DD para semana/fim_de_semana; vazio nas outras telas.') }),
    },
  },
];

interface Open { to: string; label: string }
interface State { monday: string; people: Person[]; applied: boolean; weeks: Set<string>; weekends: Set<string>; open?: Open }

/** Telas do painel que o assistente pode abrir. */
const SCREENS: Record<string, { path: string; label: string }> = {
  inicio: { path: '/', label: 'Início' }, semana: { path: '/semana', label: 'Escala da semana' }, fim_de_semana: { path: '/escala', label: 'Fim de semana' },
  faltas_e_sobras: { path: '/ocorrencias', label: 'Faltas e sobras' }, escalas_importadas: { path: '/importadas', label: 'Escalas importadas' },
  pessoas: { path: '/pessoas', label: 'Pessoas' }, linhas: { path: '/linhas', label: 'Linhas' }, onibus: { path: '/onibus', label: 'Ônibus' },
  servicos: { path: '/servicos', label: 'Serviços' }, relatorios: { path: '/relatorio', label: 'Relatórios' }, historico: { path: '/historico', label: 'Histórico' },
  configuracoes: { path: '/configuracoes', label: 'Configurações' },
};
const weekScreen = (m: string): Open => ({ to: `/semana?semana=${m}`, label: `Escala da semana ${fmtDate(m).slice(0, 5)} a ${fmtDate(addDays(m, 4)).slice(0, 5)}` });
const weekendScreen = (sat: string): Open => ({ to: `/escala?sabado=${sat}`, label: `Fim de semana ${fmtDate(sat).slice(0, 5)} e ${fmtDate(addDays(sat, 1)).slice(0, 5)}` });
async function runTool(q: Q, user: string, name: string, args: Record<string, unknown>, st: State) {
  const pessoa = (id: unknown) => {
    const p = st.people.find((x) => x.id === Number(id));
    if (!p) throw new HttpError(404, `Pessoa ${String(id)} não encontrada. Use buscar_pessoas primeiro.`);
    return p;
  };
  switch (name) {
    case 'buscar_pessoas': {
      const found = findPeople(st.people, str(args.nome)).slice(0, 12);
      await ensureRotation(q, st.monday);
      return found.length ? found.map((p) => personInfo(p, st.monday)) : { aviso: `Ninguém com "${str(args.nome)}" no cadastro.` };
    }
    case 'escala_da_pessoa': {
      const p = pessoa(args.pessoa_id);
      const { de, ate } = period(args as { de?: string; ate?: string });
      const rows = (await workBetween(q, de, ate)).map((w) => ({ w, r: roleIn(w, p) })).filter((x) => x.r);
      const total = rows.reduce((t, x) => t + serviceMinutes(x.w.inicio, x.w.fim), 0);
      return {
        pessoa: p.name, periodo: `${fmtDate(de)} a ${fmtDate(ate)}`, servicos: rows.length, horas: hm(total),
        lista: rows.slice(0, MAX_ROWS).map(({ w, r }) => ({ dia: dia(w.date), linha: w.linha, carro: w.carro, horario: `${w.inicio}-${w.fim}`, funcao: r,
          parceiro: r === 'motorista' ? w.cobrador || '(vaga)' : w.motorista || '(vaga)', origem: w.origem, status: w.status })),
      };
    }
    case 'escala_do_dia': {
      const d = str(args.data);
      if (!isValidDate(d)) throw new HttpError(400, 'Data inválida.');
      const linha = str(args.linha).trim();
      const rows = (await workBetween(q, d, d)).filter((w) => !linha || w.linha === linha || w.linha.endsWith(linha));
      return { dia: dia(d), servicos: rows.length, lista: rows.slice(0, MAX_ROWS).map((w) => ({ linha: w.linha, carro: w.carro, horario: `${w.inicio}-${w.fim}`, motorista: w.motorista || '(vaga)', cobrador: w.cobrador || '(vaga)', origem: w.origem })) };
    }
    case 'horas': {
      const { de, ate } = period(args as { de?: string; ate?: string });
      const settings = await repo.getSettings(q);
      const items = (await workBetween(q, de, ate)).filter((w) => !w.origem.startsWith('escala importada')).map((w) => ({
        date: w.date, startTime: w.inicio, endTime: w.fim, driverId: w.motoristaId, driverName: w.motorista, conductorId: w.cobradorId, conductorName: w.cobrador,
      }));
      const all = hoursByPerson(items, settings.dailyHours ?? 6);
      const pid = Number(args.pessoa_id) || 0;
      const fmt = (h: (typeof all)[number]) => ({ nome: h.name, funcao: h.role, dias: h.days, servicos: h.services, horas: hm(h.minutes), hora_extra: hm(h.overtime) });
      if (pid) { const h = all.find((x) => x.personId === pid); return h ? fmt(h) : { aviso: `${pessoa(pid).name} não tem serviço nesse período.` }; }
      return { periodo: `${fmtDate(de)} a ${fmtDate(ate)}`, jornada_diaria: `${settings.dailyHours ?? 6}h`, pessoas: all.length, mais_horas: [...all].sort((a, b) => b.minutes - a.minutes).slice(0, 25).map(fmt) };
    }
    case 'faltas_e_sobras': {
      const { de, ate } = period(args as { de?: string; ate?: string }, 30);
      const pid = Number(args.pessoa_id) || 0;
      const list = (await listOccurrences(q, de, ate)).filter((o) => !pid || o.personId === pid);
      return list.length ? list.slice(0, MAX_ROWS).map((o) => ({ pessoa: o.personName, tipo: o.kind, de: dia(o.dateFrom), ate: dia(o.dateTo), dobra: o.doubleDate ? dia(o.doubleDate) : undefined, obs: o.note || undefined }))
        : { aviso: 'Nenhuma falta ou sobra registrada nesse período.' };
    }
    case 'quem_esta_livre': {
      const d = str(args.data);
      if (!isValidDate(d)) throw new HttpError(400, 'Data inválida.');
      const busy = new Set<number>();
      for (const w of await workBetween(q, d, d)) for (const p of st.people) if (roleIn(w, p)) busy.add(p.id);
      for (const o of await listOccurrences(q, d, d)) busy.add(o.personId);
      const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
      const funcao = str(args.funcao);
      const regime = (await repo.getSettings(q)).regime;
      await ensureRotation(q, d);
      const free = st.people.filter((p) => p.active && !busy.has(p.id) && !onVacation(p, d) && !regimeOff(p, d, regime) && (!funcao || p.role === funcao));
      free.sort((x, y) => Number(!!y.folguista) - Number(!!x.folguista)); // folguistas primeiro
      return { dia: dia(d), livres: free.length, lista: free.slice(0, MAX_ROWS).map((p) => ({ id: p.id, nome: p.name, funcao: p.role, turno: p.shiftName, folguista: !!p.folguista })) };
    }
    case 'situacao_das_escalas': {
      const { de, ate } = period(args as { de?: string; ate?: string }, 13);
      const wk = await q<Row>(`SELECT s.monday, s.status, s.updated_at, COUNT(e.uid) AS n,
          SUM(CASE WHEN e.driver_id IS NULL THEN 1 ELSE 0 END + CASE WHEN e.conductor_id IS NULL THEN 1 ELSE 0 END) AS vagas
        FROM week_schedules s LEFT JOIN week_entries e ON e.schedule_id = s.id
        WHERE s.status <> 'cancelada' AND s.monday BETWEEN ? AND ? GROUP BY s.id, s.monday, s.status, s.updated_at ORDER BY s.monday`, [addDays(de, -6), ate]);
      const we = await q<Row>(`SELECT s.saturday, s.status, s.updated_at, COUNT(e.uid) AS n,
          SUM(CASE WHEN e.driver_id IS NULL THEN 1 ELSE 0 END + CASE WHEN e.conductor_id IS NULL THEN 1 ELSE 0 END) AS vagas
        FROM schedules s LEFT JOIN schedule_entries e ON e.schedule_id = s.id
        WHERE s.status <> 'cancelada' AND s.saturday BETWEEN ? AND ? GROUP BY s.id, s.saturday, s.status, s.updated_at ORDER BY s.saturday`, [addDays(de, -1), ate]);
      return {
        semanas: wk.map((r) => ({ semana: `${fmtDate(str(r.monday))} a ${fmtDate(addDays(str(r.monday), 4))}`, status: str(r.status), servicos: Number(r.n), vagas_vazias: Number(r.vagas ?? 0) })),
        fins_de_semana: we.map((r) => ({ fim_de_semana: `${fmtDate(str(r.saturday))} e ${fmtDate(addDays(str(r.saturday), 1))}`, status: str(r.status), servicos: Number(r.n), vagas_vazias: Number(r.vagas ?? 0) })),
      };
    }
    case 'linhas_e_horarios': {
      const lines = await repo.listLines(q);
      const code = str(args.linha).trim();
      if (!code) return lines.filter((l) => l.active).map((l) => ({ linha: l.code, itinerario: l.description ?? '' }));
      const l = lines.find((x) => x.code === code) ?? lines.find((x) => x.code.endsWith(code));
      if (!l) return { aviso: `Linha ${code} não cadastrada.` };
      const times = await q<Row>('SELECT day_type, time, direction FROM line_times WHERE line_id = ? ORDER BY day_type, time', [l.id]);
      const by = (d: string) => times.filter((t) => t.day_type === d).map((t) => `${str(t.time)}${t.direction ? ` (${str(t.direction)})` : ''}`);
      return { linha: l.code, itinerario: l.description ?? '', dias_uteis: by('util'), sabado: by('sabado'), domingo: by('domingo') };
    }
    case 'alterar_escala_da_semana': {
      const plan = { reply: '', action: 'nenhuma', week: '', pins: [], absences: [], sobras: [], ...args } as PlanOut;
      const r = await applyPlan(q, user, plan, { monday: st.monday, people: st.people });
      if (r.applied || r.absences || plan.sobras.length) st.applied = true;
      if (r.applied) { st.weeks.add(r.monday); st.open = weekScreen(r.monday); }
      else if (r.absences || plan.sobras.length) st.open ??= { to: '/ocorrencias', label: 'Faltas e sobras' };
      return { resultado: r.reply, semana: `${fmtDate(r.monday)} a ${fmtDate(addDays(r.monday, 4))}`, salvo: !!r.applied, vagas_sem_gente: r.applied?.unfilled ?? 0, problemas: r.applied?.errors ?? 0 };
    }
    case 'gerar_fim_de_semana': {
      const sat = weekendSaturdayOf(str(args.sabado));
      if (!sat) throw new HttpError(400, `${str(args.sabado)} não é sábado nem domingo.`);
      const label = `${fmtDate(sat)} e ${fmtDate(addDays(sat, 1))}`;
      const g = await generateWeekend(q, sat);
      if (g.existing?.status === 'confirmada') return { aviso: `A escala do fim de semana ${label} já está confirmada. Para mudar, abra "Fim de semana" e use "Editar escala confirmada".` };
      if (!g.entries.length) return { aviso: 'Não há serviços de sábado/domingo cadastrados (tela Serviços).' };
      const saved = g.existing
        ? await updateSchedule(q, user, g.existing.id, { entries: g.entries, version: g.existing.version, action: 'gerada pelo assistente' })
        : await createSchedule(q, user, { saturday: sat, entries: g.entries });
      st.applied = true; st.weekends.add(sat); st.open = weekendScreen(sat);
      return {
        salvo: true, fim_de_semana: label, status: saved.status, servicos: saved.entries.length, vagas_sem_gente: g.unfilled.length,
        repetiu_de: g.basedOn ? fmtDate(g.basedOn) : 'nenhum (primeira escala)', vagas: g.unfilled.slice(0, 10).map((u) => u.description),
      };
    }
    case 'gerar_dias_da_semana': {
      const dias = (Array.isArray(args.dias) ? args.dias : []).map(str).filter(isValidDate).sort();
      if (!dias.length) throw new HttpError(400, 'Informe os dias (AAAA-MM-DD).');
      const monday = mondayOf(dias[0]);
      const existing = await openWeek(q, monday);
      if (existing?.status === 'confirmada') return { aviso: `A escala da semana de ${fmtDate(monday)} está confirmada. Reabra na tela da semana para o assistente alterar.` };
      const r = await proposeWeekDays(q, monday, dias);
      await saveWeek(q, user, { monday, entries: r.entries, id: existing?.id ?? null, source: 'assistente', notes: existing?.notes ?? null });
      st.applied = true; st.weeks.add(monday); st.open = weekScreen(monday);
      return { salvo: true, dias: r.days.map(dia), trocas: r.changed, vagas_sem_gente: r.unfilled, outros_dias: 'sem mudança' };
    }
    case 'abrir_tela': {
      const t = SCREENS[str(args.tela)];
      if (!t) throw new HttpError(400, 'Tela desconhecida.');
      const d = str(args.data);
      if (args.tela === 'semana') st.open = weekScreen(mondayOf(isValidDate(d) ? d : todayLocal()));
      else if (args.tela === 'fim_de_semana') {
        const sat = isValidDate(d) ? weekendSaturdayOf(d) ?? addDays(mondayOf(d), 5) : addDays(mondayOf(todayLocal()), 5);
        st.open = weekendScreen(sat);
      } else st.open = { to: t.path, label: t.label };
      return { ok: true, abrindo: st.open.label };
    }
    default: throw new HttpError(400, `Ferramenta desconhecida: ${name}`);
  }
}

/** Calendário das semanas próximas, para a IA converter "próxima semana", "dia 15", "sábado que vem" em datas certas. */
function calendar(today: string) {
  const cur = mondayOf(today);
  const name = (k: number) => (k === -1 ? 'semana passada' : k === 0 ? 'esta semana' : k === 1 ? 'próxima semana' : k < 0 ? `${-k} semanas atrás` : `daqui a ${k} semanas`);
  return [-2, -1, 0, 1, 2, 3, 4].map((k) => {
    const m = addDays(cur, k * 7);
    return `- ${name(k)}: seg ${fmtDate(m)} a sex ${fmtDate(addDays(m, 4))} (week=${m}); fim de semana sáb ${fmtDate(addDays(m, 5))} e dom ${fmtDate(addDays(m, 6))} (sabado=${addDays(m, 5)})`;
  }).join('\n');
}

const SYSTEM = (today: string, extra: string) => `Você é o assistente da escaladora de uma empresa de ônibus do DF (sistema EscalaBus). Fale português do Brasil, direto e cordial.
Hoje é ${dayLabel(today).toLowerCase()}, ${fmtDate(today)}.
Calendário:
${calendar(today)}

Como trabalhar:
- Antes de responder sobre pessoas, escalas, horas, faltas ou linhas, CONSULTE as ferramentas. Nunca diga que não tem acesso: você tem.
- Para uma pessoa citada pelo nome, use buscar_pessoas; se houver mais de uma, pergunte qual (mostre as opções com função e turno).
- Descubra pelo calendário a data de que ela fala ("próxima semana", "dia 15", "sexta", "sábado que vem"). Dia de segunda a sexta = escala da semana (week = segunda daquela semana); sábado ou domingo = escala do fim de semana (gerar_fim_de_semana). "A semana" sem mais nada = esta semana. Se não der para saber qual semana, pergunte antes de alterar.
- "A passada" depois de falar de uma pessoa = a escala dela na semana passada. Use o contexto da conversa.
- Sem período informado numa pergunta, use esta semana (segunda a domingo). Se não achar nada, procure também a semana anterior e diga o que encontrou.
- Só altere escalas (alterar_escala_da_semana, gerar_fim_de_semana) quando a gestora pedir. Ausências e sobras pedidas são registradas com alterar_escala_da_semana.
- Ausência = não trabalha naquele(s) dia(s). Sobra = folga num dia (off) e dobra, fazendo dois serviços, em outro (double); "dobra no sábado para folgar no domingo" é sobra com off dom e double sab. O sistema aplica as duas regras ao montar: na dobra a pessoa assume um segundo serviço, mesmo que a escala já esteja preenchida.
- Semana (seg a sex) com ausência/sobra: uma chamada de alterar_escala_da_semana com action "gerar" (ou "ajustar" se a semana já existe e só isso muda) e as ausências/sobras juntas.
- Falta no meio da semana ("fulano pegou atestado quinta e sexta, cobre"): registre a ausência com alterar_escala_da_semana (action "nenhuma") e depois gerar_dias_da_semana só com esses dias; os outros dias não mudam.
- Fim de semana com ausência/sobra: primeiro alterar_escala_da_semana com action "nenhuma" (week = segunda daquela semana) para registrar, depois gerar_fim_de_semana. Confira no resultado se a pessoa ficou com dois serviços no dia da dobra e conte isso na resposta.
- Depois de alterar, diga qual semana ou fim de semana foi alterado, com as datas (a tela abre sozinha). Se ela pedir para ver/abrir uma tela, use abrir_tela.
- Regras da montagem: fixação = pessoa X na linha/horário Y nos dias Z (vale fora do turno dela); linhas podem vir só pelo final (".6"); 6 da manhã = 06:00.
- Respostas curtas, em texto simples (sem markdown, sem tabelas). Para listas use uma linha por item começando com "- ". Datas como "seg 07/12". Não invente dados.
${extra}`;

/** Conversa com o assistente: histórico recente do usuário + ferramentas, até a resposta final. */
export async function chatAssistant(q: Q, user: string, input: { monday?: string; message: string }, deps: { client?: Pick<OpenAI, 'chat'> } = {}) {
  if (!assistantEnabled() && !deps.client) throw new HttpError(400, 'Assistente não configurado: falta a chave OPENAI_API_KEY no servidor.');
  const settings = await repo.getSettings(q);
  const people = await repo.listPeople(q);
  const today = todayLocal();
  const monday = input.monday ?? mondayOf(today);
  const st: State = { monday, people, applied: false, weeks: new Set(), weekends: new Set() };
  const since = new Date(Date.now() - 12 * 3600_000).toISOString();
  const past = (await q<Row>('SELECT prompt, reply FROM assistant_log WHERE username = ? AND at >= ? ORDER BY id DESC LIMIT 8', [user, since])).reverse();
  const messages: ChatCompletionMessageParam[] = [
    { role: 'system', content: SYSTEM(today, settings.aiRules ? `\nInstruções permanentes da empresa:\n${settings.aiRules}` : '') },
    ...past.flatMap((r) => [{ role: 'user' as const, content: str(r.prompt) }, { role: 'assistant' as const, content: str(r.reply) }]),
    { role: 'user', content: input.message },
  ];
  const TOOLS = tools();
  const client = deps.client ?? new OpenAI({ timeout: 45_000, maxRetries: 0 });
  const deadline = Date.now() + (process.env.VERCEL ? 50_000 : 110_000);
  let reply = '';
  try {
    for (let round = 0; round < 8; round++) {
      const last = round === 7 || Date.now() > deadline - 8_000;
      const r = await client.chat.completions.create({ model: settings.aiModel || DEFAULT_AI_MODEL, messages, tools: TOOLS, tool_choice: last ? 'none' : 'auto' });
      const msg = r.choices[0]?.message;
      if (!msg) break;
      if (msg.refusal) { reply = msg.refusal; break; }
      const calls = msg.tool_calls ?? [];
      if (!calls.length) { reply = (msg.content ?? '').trim(); break; }
      messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: calls });
      for (const c of calls) {
        if (c.type !== 'function') continue;
        let out: unknown;
        try { out = await runTool(q, user, c.function.name, JSON.parse(c.function.arguments || '{}') as Record<string, unknown>, st); }
        catch (e) { out = { erro: e instanceof Error ? e.message : String(e) }; }
        messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(out).slice(0, 60_000) });
      }
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e instanceof OpenAI.AuthenticationError) throw new HttpError(502, 'Chave OPENAI_API_KEY inválida.');
    if (e instanceof OpenAI.RateLimitError) throw new HttpError(503, 'Limite da OpenAI atingido (créditos ou muitas chamadas). Tente mais tarde.');
    if (e instanceof OpenAI.NotFoundError) throw new HttpError(502, `Modelo "${settings.aiModel}" não disponível na sua conta OpenAI. Troque em Configurações.`);
    if (e instanceof OpenAI.APIConnectionTimeoutError) throw new HttpError(504, 'O assistente demorou demais. Tente de novo ou faça um pedido mais curto.');
    if (e instanceof OpenAI.APIError) throw new HttpError(502, `Falha no assistente (${e.status ?? 'rede'}).`);
    throw e;
  }
  if (!reply) reply = 'Não consegui concluir. Pode repetir o pedido de outro jeito?';
  await q('INSERT INTO assistant_log (at, username, monday, prompt, reply, ok) VALUES (?, ?, ?, ?, ?, 1)', [nowIso(), user, monday, input.message, reply]);
  return { reply, applied: st.applied ? { ok: true } : null, weeks: [...st.weeks], weekends: [...st.weekends], open: st.open ?? null };
}
