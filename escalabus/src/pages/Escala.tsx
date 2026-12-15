import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import jspreadsheet from 'jspreadsheet-ce';
import 'jspreadsheet-ce/dist/jspreadsheet.css';
import 'jsuites/dist/jsuites.css';
import { ApiError, getCached, get, recallLast, rememberLast, send } from '../api';
import { useApp } from '../state';
import { Empty, Field, fmtDateTime, IssuesPanel, Modal, StatusBadge } from '../components/ui';
import { WhatsAppDialog } from '../components/WhatsAppDialog';
import { Icon } from '../components/Icons';
import { PageHeader } from '../components/PageHeader';
import { OffPanel } from '../components/OffPanel';
import { EscalaTabs } from '../components/EscalaTabs';
import { nameEditor } from './Semana';
import { buildPdf, pdfFileName } from '../pdf';
import { downloadBlob, offForImage, renderSheetsPng, type ImageSheet } from '../lib/scheduleImage';
import type { GenerateResponse, WeekendData } from '../types';
import type { Bus, Entry, Issue, Line, Person, Schedule } from '../../shared/types';
import { buildContextMaps, canConfirm, hasErrors, validateSchedule, type RuleContext } from '../../shared/rules';
import { compareEntries, newId } from '../../shared/generator';
import { indexOccurrences } from '../../shared/occurrences';
import { setRotationPlan } from '../../shared/week';
import { addDays, dayLabel, fmtDate, fmtHours, isSaturday, isValidDate, nextSaturday, serviceMinutes, sundayOf, todayLocal, weekendSaturdayOf } from '../../shared/time';

interface Working { entries: Entry[]; dirty: boolean; fromProposal: boolean }

// colunas da planilha (iguais às da escala da semana)
const C = { seq: 0, bus: 1, start: 2, line: 3, end: 4, hours: 5, driver: 6, conductor: 7, shift: 8, id: 9, service: 10 } as const;
type Cell = string | number | boolean | null | undefined;
const str = (v: Cell) => (v == null ? '' : String(v)).trim();
const normHM = (v: string) => { const m = /^(\d{1,2})\s*[:hH.]?\s*(\d{2})$/.exec(v.trim()); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : v.trim(); };
const hoursOf = (a: string, b: string) => { const m = serviceMinutes(a, b); return m ? fmtHours(m) : ''; };
const up = (v: string) => v.trim().toUpperCase();

function toRows(entries: Entry[], date: string): Cell[][] {
  return entries.filter((e) => e.date === date).map((e, i) => [
    i + 1, e.busFleet, e.startTime, e.lineCode, e.endTime, hoursOf(e.startTime, e.endTime), e.driverName, e.conductorName, e.shiftName, e.id, e.serviceId ?? '',
  ]);
}

interface Lookup { lines: Map<string, Line>; buses: Map<string, Bus>; drivers: Map<string, Person>; conductors: Map<string, Person> }

/** Linhas da planilha -> serviços da escala (código da linha, número do carro e nomes viram os ids do cadastro). */
function fromRows(rows: Cell[][], date: string, prev: Map<string, Entry>, lk: Lookup): Entry[] {
  const out: Entry[] = [];
  for (const r of rows) {
    if ([C.bus, C.start, C.line, C.end, C.driver, C.conductor].every((i) => !str(r[i]))) continue;
    const id = str(r[C.id]) || newId();
    const old = prev.get(id);
    const line = lk.lines.get(up(str(r[C.line])));
    const bus = lk.buses.get(up(str(r[C.bus])));
    const dn = up(str(r[C.driver])), cn = up(str(r[C.conductor]));
    const driver = lk.drivers.get(dn), conductor = lk.conductors.get(cn);
    out.push({
      id, date, serviceId: str(r[C.service]) ? Number(r[C.service]) : old?.serviceId ?? null,
      lineId: line?.id ?? null, lineCode: line?.code ?? str(r[C.line]), lineDescription: line?.description ?? null,
      busId: bus?.id ?? null, busFleet: bus?.fleetNumber ?? str(r[C.bus]), busPlate: bus?.plate ?? '',
      startTime: normHM(str(r[C.start])), endTime: normHM(str(r[C.end])), shiftName: str(r[C.shift]),
      driverId: driver?.id ?? null, driverName: driver?.name ?? dn,
      conductorId: conductor?.id ?? null, conductorName: conductor?.name ?? cn,
    });
  }
  return out;
}

/** Avisos de digitação: nome, linha ou carro que não existem no cadastro (o servidor não guarda o que não reconhece). */
function typingIssues(entries: Entry[]): Issue[] {
  const out: Issue[] = [];
  for (const e of entries) {
    const at = `${fmtDate(e.date).slice(0, 5)} ${e.startTime}`;
    if (e.lineCode && e.lineId == null) out.push({ code: 'LINE_NOT_FOUND', severity: 'error', entryId: e.id, message: `${at}: linha "${e.lineCode}" não está cadastrada.` });
    if (e.busFleet && e.busId == null) out.push({ code: 'BUS_NOT_FOUND', severity: 'error', entryId: e.id, message: `${at}: carro "${e.busFleet}" não está cadastrado.` });
    if (e.driverName && e.driverId == null) out.push({ code: 'PERSON_NOT_FOUND', severity: 'error', entryId: e.id, role: 'driver', message: `${at}: motorista "${e.driverName}" não está no cadastro.` });
    if (e.conductorName && e.conductorId == null) out.push({ code: 'PERSON_NOT_FOUND', severity: 'error', entryId: e.id, role: 'conductor', message: `${at}: cobrador "${e.conductorName}" não está no cadastro.` });
  }
  return out;
}

export function EscalaPage() {
  const { catalog, online, toast, me } = useApp();
  const [params, setParams] = useSearchParams();
  const initialSat = (() => {
    const p = params.get('sabado');
    if (p && isSaturday(p)) return p;
    const last = recallLast('saturday');
    return last && isSaturday(last) ? last : nextSaturday(todayLocal());
  })();
  const [saturday, setSaturday] = useState(initialSat);
  const [data, setData] = useState<WeekendData | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [fromCache, setFromCache] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [working, setWorking] = useState<Working | null>(null);
  const [proposal, setProposal] = useState<GenerateResponse | null>(null);
  const [reasonFor, setReasonFor] = useState<null | 'save' | 'cancel'>(null);
  const [serverIssues, setServerIssues] = useState<Issue[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showAudit, setShowAudit] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [activeDay, setActiveDay] = useState(0);
  const [rev, setRev] = useState(0); // recria a planilha quando os dados mudam por fora (sortear, carregar, descartar)
  const [wa, setWa] = useState(false);

  const load = useCallback(async (sat: string) => {
    setLoadErr(null);
    try {
      const r = await getCached<WeekendData>(`/api/weekend/${sat}`);
      setData(r.data); setSavedAt(r.savedAt); setFromCache(r.fromCache);
      rememberLast('saturday', sat);
    } catch (e) { setData(null); setLoadErr((e as Error).message); }
    setRev((x) => x + 1);
  }, []);

  useEffect(() => {
    setWorking(null); setProposal(null); setServerIssues(null); setUnlocked(false);
    void load(saturday);
    setParams({ sabado: saturday }, { replace: true });
  }, [saturday, load, setParams]);

  // outro fim de semana pedido pela URL (ex.: o assistente abriu esta tela)
  const urlSat = params.get('sabado');
  useEffect(() => {
    if (urlSat && isSaturday(urlSat) && urlSat !== saturday) setSaturday(urlSat);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlSat]);

  // o assistente salvou este fim de semana: recarrega (pergunta se houver alterações não salvas)
  useEffect(() => {
    const h = (e: Event) => {
      if ((e as CustomEvent<{ saturday: string }>).detail?.saturday !== saturday) return;
      if ((working?.dirty || proposal) && !confirm('O assistente alterou a escala deste fim de semana. Recarregar e descartar as suas alterações não salvas?')) return;
      setWorking(null); setProposal(null); setServerIssues(null); setUnlocked(false);
      void load(saturday);
    };
    window.addEventListener('escalabus:weekend-changed', h);
    return () => window.removeEventListener('escalabus:weekend-changed', h);
  }, [saturday, working, proposal, load]);

  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (working?.dirty || proposal) e.preventDefault(); };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [working, proposal]);

  const schedule: Schedule | null = data?.schedule ?? null;
  const ctx: RuleContext | null = useMemo(() => {
    if (!catalog || !data) return null;
    // folgas do rodízio 5x2 calculadas no servidor (pela necessidade de cada dia)
    if (data.context.rotation) setRotationPlan(addDays(saturday, -5), new Map(Object.entries(data.context.rotation).map(([k, v]) => [Number(k), v])));
    return {
      saturday, ...buildContextMaps(catalog.people, catalog.lines, catalog.buses),
      otherConfirmed: data.context.otherConfirmed, settings: catalog.settings,
      baseline: schedule?.entries, historyMissing: data.context.historyMissing,
      occ: indexOccurrences(data.context.occurrences ?? [], saturday, sundayOf(saturday)),
      weekWork: new Map(Object.entries(data.context.weekWork ?? {}).map(([k, v]) => [Number(k), new Set(v)])),
    };
  }, [catalog, data, saturday, schedule]);

  const shown: Entry[] = useMemo(() => working?.entries ?? proposal?.entries ?? schedule?.entries ?? [], [working, proposal, schedule]);
  const issues = useMemo(() => {
    if (!ctx) return data?.issues ?? [];
    if (!working && !proposal && !schedule) return validateSchedule([], ctx).filter((i) => i.severity === 'warning');
    const typed = typingIssues(shown);
    // o que foi digitado e não existe no cadastro aparece uma vez só (sem repetir "vaga sem preenchimento")
    const typedKeys = new Set(typed.map((i) => `${i.entryId}|${i.role ?? ''}`));
    return [...typed, ...validateSchedule(shown, ctx).filter((i) => !(i.code === 'UNFILLED' && typedKeys.has(`${i.entryId}|${i.role ?? ''}`)))];
  }, [ctx, shown, working, proposal, schedule, data]);

  const lookup: Lookup | null = useMemo(() => {
    if (!catalog) return null;
    const ppl = (role: string) => new Map(catalog.people.filter((p) => p.role === role).map((p) => [up(p.name), p]));
    return {
      lines: new Map(catalog.lines.map((l) => [up(l.code), l])),
      buses: new Map(catalog.buses.map((b) => [up(b.fleetNumber), b])),
      drivers: ppl('motorista'), conductors: ppl('cobrador'),
    };
  }, [catalog]);

  const people = catalog?.people ?? [];
  const drivers = useMemo(() => people.filter((p) => p.active && p.role === 'motorista').map((p) => p.name).sort(), [people]);
  const conductors = useMemo(() => people.filter((p) => p.active && p.role === 'cobrador').map((p) => p.name).sort(), [people]);

  if (!catalog || !lookup) return <p>Carregando…</p>;

  const st = schedule?.status;
  const editable = online && st !== 'cancelada' && (st !== 'confirmada' || unlocked);
  const sat = saturday, sun = sundayOf(saturday);
  const dates = [sat, sun];
  const pending = !!(working?.dirty || proposal);
  const confirmLeave = () => !pending || confirm('Há alterações não salvas nesta escala. Descartar?');
  const goTo = (s: string) => { if (!confirmLeave()) return; setSaturday(s); };
  const onDate = (v: string) => {
    if (!isValidDate(v)) return;
    const s = weekendSaturdayOf(v);
    if (!s) { toast(`${dayLabel(v)} não é dia de escala: escolha um sábado ou domingo.`, 'err'); return; }
    goTo(s);
  };

  const fail = (e: unknown) => {
    if (e instanceof ApiError) {
      if (e.details?.issues) setServerIssues(e.details.issues);
      toast(e.message, 'err');
      if (e.status === 409) void load(saturday);
    } else toast(String(e), 'err');
  };
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setServerIssues(null);
    try { await fn(); } catch (e) { fail(e); } finally { setBusy(null); }
  };

  /** Alteração feita fora da planilha (sortear, montar, limpar): recria a planilha com o resultado. */
  const replace = (next: Entry[]) => {
    setWorking((w) => ({ entries: [...next].sort(compareEntries), dirty: true, fromProposal: w?.fromProposal ?? !!proposal }));
    setProposal(null); setRev((x) => x + 1);
  };
  /** Alteração digitada na planilha: não reordena nem recria, só guarda. */
  const onSheet = (next: Entry[]) => {
    setWorking((w) => ({ entries: next, dirty: true, fromProposal: w?.fromProposal ?? !!proposal }));
    setProposal(null);
  };

  /** Gera a escala inteira (segunda a domingo) e salva as duas partes como rascunho. */
  const generate = () => {
    if ((pending || schedule) && !confirm('Gerar a escala de segunda a domingo substitui o rascunho da semana e o deste fim de semana (as alterações não salvas serão perdidas). Escalas confirmadas não são alteradas. Continuar?')) return;
    const monday = addDays(saturday, -5);
    void run('Montando segunda a domingo…', async () => {
      const r = await send<{ notes: string[]; week: { unfilled: number } | null; weekend: { entries: number; unfilled: number } | null; limit: number; regime: string; people: number; full: number; over: number }>(
        'POST', '/api/week/full', { monday, seed: Date.now() % 2147483647 });
      setWorking(null); setProposal(null); setUnlocked(false);
      await load(saturday);
      window.dispatchEvent(new CustomEvent('escalabus:week-changed', { detail: { monday } }));
      const vac = (r.week?.unfilled ?? 0) + (r.weekend?.unfilled ?? 0);
      toast([
        `Escala de segunda a domingo salva como rascunho (${r.regime}).`,
        `${r.people} pessoa(s) escalada(s), ${r.full} com ${r.limit} dias${r.over ? `, ${r.over} acima do limite` : ''}.`,
        vac ? `${vac} vaga(s) sem gente disponível.` : 'Todas as vagas preenchidas.',
        ...r.notes,
      ].join(' '), r.over || r.notes.some((n) => n.includes('não foi salvo')) ? 'err' : undefined);
    });
  };

  const persist = (entries: Entry[], reason?: string) => run('Salvando…', async () => {
    if (!schedule) await send<Schedule>('POST', '/api/schedules', { saturday, entries });
    else await send<Schedule>('PUT', `/api/schedules/${schedule.id}`, { entries, version: schedule.version, reason: reason ?? null });
    toast(schedule?.status === 'confirmada' ? 'Alterações salvas e registradas.' : 'Escala do fim de semana salva.');
    setWorking(null); setProposal(null); setUnlocked(false);
    await load(saturday);
  });

  const save = async () => {
    const entries = working?.entries ?? proposal?.entries;
    if (!entries) return;
    if (st === 'confirmada') { setReasonFor('save'); return; }
    if ((proposal || working?.fromProposal) && schedule && !confirm(`Já existe um rascunho salvo (${schedule.entries.length} serviços, ${fmtDateTime(schedule.updatedAt)}). Substituir?`)) return;
    await persist(entries);
  };

  const discard = () => {
    if (pending && !confirm('Descartar as alterações não salvas?')) return;
    setWorking(null); setProposal(null); setUnlocked(false); setServerIssues(null); setRev((x) => x + 1);
  };

  const doConfirm = () => {
    if (!schedule || !confirm('Confirmar a escala? Ela passa a valer para a regra de alternância dos próximos fins de semana.')) return;
    void run('Confirmando…', async () => {
      await send('POST', `/api/schedules/${schedule.id}/confirm`, { version: schedule.version });
      toast('Escala confirmada.');
      await load(saturday);
    });
  };

  const doCancel = (reason: string) => run('Cancelando…', async () => {
    if (!schedule) return;
    await send('POST', `/api/schedules/${schedule.id}/cancel`, { version: schedule.version, reason });
    toast('Escala cancelada. Ela fica no histórico e não conta para as restrições.');
    await load(saturday);
  });

  const clearPeople = () => {
    if (!confirm('Limpar todos os motoristas e cobradores desta escala? Linhas, ônibus e horários são mantidos.')) return;
    replace(shown.map((e) => ({ ...e, driverId: null, driverName: '', conductorId: null, conductorName: '' })));
  };

  const exportPdf = () => {
    if (!shown.length) { toast('Não há serviços para exportar.', 'err'); return; }
    const status = working || proposal ? 'rascunho' : st ?? 'rascunho';
    buildPdf(shown, { companyName: catalog.settings.companyName, dates: [sat, sun], detailed: false, status, demo: me?.mode === 'demo' })
      .save(pdfFileName([sat, sun], me?.mode === 'demo'));
  };

  const sheetsFor = (idx: number[]): ImageSheet[] => idx.map((i) => {
    const date = dates[i];
    return {
      title: `ESCALA ${dayLabel(date).toUpperCase()} ${fmtDate(date).replace(/\//g, '-')}`,
      subtitle: catalog.settings.companyName,
      rows: shown.filter((e) => e.date === date).map((e, k) => ({
        seq: String(k + 1), bus: e.busFleet, start: e.startTime, line: e.lineCode, end: e.endTime, hours: hoursOf(e.startTime, e.endTime),
        driver: e.driverName, conductor: e.conductorName, mark: !e.driverName || !e.conductorName ? 'vacancy' : undefined,
      })),
      off: offForImage(shown.filter((e) => e.date === date), catalog.people, data?.off?.[date]),
    };
  });
  const image = (which: 'day' | 'weekend') => run('Gerando imagem…', async () => {
    const blob = await renderSheetsPng(sheetsFor(which === 'day' ? [activeDay] : [0, 1]), `Gerada em ${new Date().toLocaleString('pt-BR')} · EscalaBus`);
    downloadBlob(blob, which === 'day' ? `escala-${dates[activeDay]}.png` : `escala-fim-de-semana-${sat}.png`);
  });

  const errorsCount = issues.filter((i) => i.severity === 'error').length;
  const vacancies = issues.filter((i) => i.code === 'UNFILLED').length;
  const openCount = issues.filter((i) => i.severity === 'incomplete').length;
  const confirmBlocked = !schedule || hasErrors(issues) || !canConfirm(issues) || pending;
  const satN = shown.filter((e) => e.date === sat).length;
  const sunN = shown.filter((e) => e.date === sun).length;

  return (
    <div className="semana escala">
      <PageHeader title="Escala" subtitle={`Sábado ${fmtDate(sat)} e domingo ${fmtDate(sun)} · ${satN} serviços no sábado, ${sunN} no domingo`}
        right={<>
          <button className="btn" onClick={() => goTo(addDays(sat, -7))} title="Fim de semana anterior"><Icon.chevronLeft /></button>
          <input type="date" className="week-pick" value={sat} onChange={(e) => onDate(e.target.value)} aria-label="Escolher sábado" />
          <button className="btn" onClick={() => goTo(addDays(sat, 7))} title="Próximo fim de semana"><Icon.chevronRight /></button>
        </>} />
      <EscalaTabs monday={addDays(sat, -5)} active="fds" onLeave={confirmLeave} />

      <div className="wk-bar no-print">
        <div className="wk-status">
          {schedule ? <StatusBadge status={schedule.status} /> : <span className="badge badge-off">Sem escala</span>}
          {schedule && <span className="muted small">v{schedule.version} · atualizada {fmtDateTime(schedule.updatedAt)}</span>}
          {proposal && <span className="badge badge-rascunho">Sorteio não salvo</span>}
          {working?.dirty && <span className="badge badge-rascunho">Alterações não salvas</span>}
          {fromCache && <span className="muted small">Cópia offline de {fmtDateTime(savedAt)}</span>}
          {busy && <span className="muted small">{busy}</span>}
        </div>
        <div className="wk-actions">
          <button className="btn btn-primary" disabled={!online || !!busy || st === 'confirmada'} onClick={generate}
            title={st === 'confirmada' ? 'Escala já confirmada: use "Editar escala confirmada"' : 'Gera e salva a escala de segunda a domingo, respeitando o regime'}><Icon.shuffle /> Gerar escala</button>
          <button className="btn" disabled={!editable || !shown.length || !!busy} onClick={clearPeople}><Icon.trash /> Limpar pessoas</button>
          <button className="btn" disabled={!shown.length || !!busy} onClick={() => void image('day')}><Icon.image /> Imagem do dia</button>
          <button className="btn" disabled={!shown.length || !!busy} onClick={exportPdf}><Icon.pdf /> PDF</button>
          <button className="btn btn-whatsapp" disabled={!shown.length} onClick={() => setWa(true)}><Icon.whatsapp /> WhatsApp</button>
          {schedule && <button className="btn btn-ghost" onClick={() => setShowAudit(true)}>Registro</button>}
          {st === 'confirmada' && !unlocked && !pending
            ? <button className="btn" disabled={!online} onClick={() => { setUnlocked(true); setRev((x) => x + 1); }}><Icon.edit /> Editar escala confirmada</button>
            : st !== 'confirmada' && <button className="btn btn-success" disabled={!online || !!busy || confirmBlocked} onClick={doConfirm}
                title={pending ? 'Salve antes de confirmar' : confirmBlocked ? 'Preencha todas as vagas e corrija os conflitos' : ''}><Icon.check /> Confirmar</button>}
          {schedule && !pending && me?.isAdmin && <button className="btn btn-danger-ghost" disabled={!online || !!busy} onClick={() => setReasonFor('cancel')}><Icon.trash /> Cancelar</button>}
          {pending && <button className="btn" onClick={discard}>Descartar</button>}
          <button className="btn btn-primary" disabled={!online || !!busy || !pending || errorsCount > 0 || (st === 'confirmada' && !canConfirm(issues))} onClick={() => void save()}
            title={errorsCount ? 'Corrija os erros (em vermelho) para salvar' : ''}>{st === 'confirmada' ? 'Salvar alterações' : 'Salvar'}</button>
        </div>
      </div>
      {loadErr && <div className="alert alert-err">{loadErr}</div>}

      <div className="wk-kpis">
        <div><strong>{shown.length}</strong><span>serviços</span></div>
        <div className={vacancies ? 'warn' : ''}><strong>{vacancies}</strong><span>vagas vazias</span></div>
        <div className={errorsCount ? 'bad' : ''}><strong>{errorsCount}</strong><span>erros</span></div>
        <div className={openCount ? 'warn' : ''}><strong>{openCount}</strong><span>pendências</span></div>
      </div>

      {st === 'confirmada' && unlocked && !pending && <div className="alert alert-info">Edição liberada: altere direto na planilha. Ao salvar, informe o motivo (fica registrado).</div>}
      {proposal && <ProposalSummary p={proposal} />}

      {data && !shown.length && !busy && (
        <div className="empty">
          Ainda não há escala deste fim de semana. Use <b>Gerar escala</b> (monta de segunda a domingo) ou digite/cole direto na planilha abaixo.
        </div>
      )}
      {data && (
        <WeekendSheet key={`${sat}-${rev}-${editable ? 1 : 0}`} dates={dates} entries={shown} issues={issues} readOnly={!editable}
          drivers={drivers} conductors={conductors} lookup={lookup} onChange={onSheet} onDay={setActiveDay} />
      )}
      <p className="muted small" style={{ marginTop: '.5rem' }}>
        Funciona como no Excel: setas, Tab e Enter navegam; Ctrl+C / Ctrl+V copiam e colam (inclusive do Excel); Ctrl+Z / Ctrl+Y desfazem e refazem;
        clique com o botão direito para inserir/excluir linhas ou ordenar. Os nomes, linhas e carros precisam existir no cadastro.
        Cores: <span className="wk-legend bad">erro</span> <span className="wk-legend warn">aviso</span> <span className="wk-legend vac">vaga vazia</span>
      </p>
      {data?.off && <OffPanel off={data.off} dates={dates} day={activeDay} />}
      <IssuesPanel issues={issues} />
      {serverIssues && hasErrors(serverIssues) && <IssuesPanel title="Validação do servidor" issues={serverIssues.filter((i) => i.severity !== 'warning')} />}

      {reasonFor && (
        <ReasonDialog
          title={reasonFor === 'cancel' ? 'Cancelar escala' : 'Salvar alterações na escala confirmada'}
          label={reasonFor === 'cancel' ? 'Motivo do cancelamento' : 'Motivo da alteração (fica no registro)'}
          danger={reasonFor === 'cancel'}
          onClose={() => setReasonFor(null)}
          onOk={async (r) => { const k = reasonFor; setReasonFor(null); if (k === 'cancel') await doCancel(r); else if (working) await persist(working.entries, r); }} />
      )}
      {showAudit && schedule && <AuditDialog scheduleId={schedule.id} onClose={() => setShowAudit(false)} />}
      {wa && <WhatsAppDialog saturday={sat} entries={shown} recipients={catalog.recipients} companyName={catalog.settings.companyName} demo={me?.mode === 'demo'} onClose={() => setWa(false)} />}
    </div>
  );
}

/* ---------------- Planilha (uma aba por dia), igual à da semana ---------------- */
function WeekendSheet({ dates, entries, issues, readOnly, drivers, conductors, lookup, onChange, onDay }: {
  dates: string[]; entries: Entry[]; issues: Issue[]; readOnly: boolean; drivers: string[]; conductors: string[]; lookup: Lookup;
  onChange: (e: Entry[]) => void; onDay: (i: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const sheets = useRef<ReturnType<typeof jspreadsheet> | null>(null);
  const prev = useRef(new Map(entries.map((e) => [e.id, e])));
  const guard = useRef(false);

  const collect = useCallback(() => {
    const ws = sheets.current;
    if (!ws) return [];
    const all: Entry[] = [];
    ws.forEach((w, i) => {
      const rows = w.getData() as Cell[][];
      const list = fromRows(rows, dates[i], prev.current, lookup);
      // linhas novas recebem um id fixo (coluna oculta) e a numeração SEQ acompanha a ordem
      let k = 0;
      guard.current = true;
      const ih = w.ignoreHistory; w.ignoreHistory = true;
      rows.forEach((r, y) => {
        if ([C.bus, C.start, C.line, C.end, C.driver, C.conductor].every((c) => !str(r[c]))) { if (str(r[C.seq])) w.setValueFromCoords(C.seq, y, '', true); return; }
        const e = list[k++];
        if (e && str(r[C.id]) !== e.id) w.setValueFromCoords(C.id, y, e.id, true);
        if (str(r[C.seq]) !== String(k)) w.setValueFromCoords(C.seq, y, k, true);
      });
      w.ignoreHistory = ih;
      guard.current = false;
      all.push(...list);
    });
    prev.current = new Map(all.map((e) => [e.id, e]));
    return all;
  }, [dates, lookup]);

  useEffect(() => {
    if (!host.current) return;
    const columns = [
      { title: 'SEQ', width: 56, align: 'center' as const, readOnly: true },
      { title: 'CARRO', width: 86, align: 'center' as const },
      { title: 'HORA', width: 70, align: 'center' as const },
      { title: 'LINHA', width: 80, align: 'center' as const },
      { title: 'REND.', width: 70, align: 'center' as const },
      { title: 'JORNADA', width: 78, align: 'center' as const, readOnly: true },
      { title: 'MOTORISTA', width: 220, type: nameEditor('we-drivers'), align: 'left' as const },
      { title: 'COBRADOR', width: 220, type: nameEditor('we-conductors'), align: 'left' as const },
      { title: 'TURNO', width: 110, align: 'left' as const },
      { title: 'id', type: 'hidden' as const },
      { title: 'serviço', type: 'hidden' as const },
    ];
    const ws = jspreadsheet(host.current, {
      tabs: true,
      toolbar: !readOnly,
      worksheets: dates.map((d) => ({
        worksheetName: `${dayLabel(d)} ${fmtDate(d).slice(0, 5)}`,
        data: toRows(entries, d),
        columns,
        minDimensions: [11, Math.max(20, entries.filter((e) => e.date === d).length + 8)] as [number, number],
        tableOverflow: true, tableHeight: '62vh', tableWidth: '100%',
        columnSorting: true, search: true, filters: true, freezeColumns: 0,
        editable: !readOnly, allowInsertColumn: false, allowDeleteColumn: false, allowRenameColumn: false, allowManualInsertColumn: false,
      })),
      onchange: (w, _cell, x, y) => {
        if (guard.current) return;
        const col = Number(x);
        if (col === C.start || col === C.end) {
          const row = w.getRowData(Number(y)) as Cell[];
          guard.current = true;
          const ih = w.ignoreHistory; w.ignoreHistory = true;
          w.setValueFromCoords(C.hours, Number(y), hoursOf(normHM(str(row[C.start])), normHM(str(row[C.end]))), true);
          w.ignoreHistory = ih;
          guard.current = false;
        }
      },
      onafterchanges: () => { if (!guard.current) onChange(collect()); },
      oninsertrow: () => onChange(collect()),
      ondeleterow: () => onChange(collect()),
      onsort: () => onChange(collect()),
      onpaste: () => onChange(collect()),
      onundo: () => onChange(collect()),
      onredo: () => onChange(collect()),
    } as Parameters<typeof jspreadsheet>[1]);
    sheets.current = ws;
    const tabs = host.current.querySelectorAll('.jtabs-headers > div');
    tabs.forEach((t, i) => t.addEventListener('click', () => onDay(i)));
    return () => { if (host.current) jspreadsheet.destroy(host.current as never, true); sheets.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // cores das células conforme as regras (motorista/cobrador por papel; linha e carro quando o erro é do serviço)
  useEffect(() => {
    const ws = sheets.current;
    if (!ws) return;
    const sev = new Map<string, string>();
    const put = (k: string, v: string) => { if (sev.get(k) !== 'bad') sev.set(k, v); };
    for (const i of issues) {
      if (!i.entryId) continue;
      const v = i.code === 'UNFILLED' ? 'vac' : i.severity === 'error' ? 'bad' : i.severity === 'incomplete' ? 'vac' : 'warn';
      if (i.role) put(`${i.entryId}|${i.role}`, v);
      else if (i.code.startsWith('LINE') || i.code === 'NO_LINE') put(`${i.entryId}|line`, v);
      else if (i.code.startsWith('BUS') || i.code === 'NO_BUS') put(`${i.entryId}|bus`, v);
      else put(`${i.entryId}|row`, v);
    }
    const BG: Record<string, string> = { bad: '#fecaca', warn: '#fef3c7', vac: '#fee2e2', '': '' };
    guard.current = true;
    ws.forEach((w) => {
      const rows = w.getData() as Cell[][];
      const styles: Record<string, string> = {};
      rows.forEach((r, y) => {
        const id = str(r[C.id]);
        const empty = [C.start, C.line, C.driver, C.conductor].every((i) => !str(r[i]));
        const row = sev.get(`${id}|row`) ?? '';
        const cellsOf: [number, string][] = [[C.driver, 'driver'], [C.conductor, 'conductor'], [C.line, 'line'], [C.bus, 'bus'], [C.start, 'row'], [C.end, 'row']];
        for (const [col, key] of cellsOf) {
          let k = key === 'row' ? row : sev.get(`${id}|${key}`) ?? '';
          if (!k && !empty && (col === C.driver || col === C.conductor) && !str(r[col])) k = 'vac';
          styles[jspreadsheet.helpers.getCellNameFromCoords(col, y)] = `background-color:${BG[k] || 'transparent'}`;
        }
      });
      const ih = w.ignoreHistory; w.ignoreHistory = true;
      w.setStyle(styles, null, null, true);
      w.ignoreHistory = ih;
    });
    guard.current = false;
  }, [issues, entries]);

  return (
    <>
      <datalist id="we-drivers">{drivers.map((n) => <option key={n} value={n} />)}</datalist>
      <datalist id="we-conductors">{conductors.map((n) => <option key={n} value={n} />)}</datalist>
      <div ref={host} className="wk-sheet" />
    </>
  );
}

function ProposalSummary({ p }: { p: GenerateResponse }) {
  return (
    <div className="card proposal">
      <strong>Proposta de sorteio</strong> — {p.entries.length} serviço(s), {p.unfilled.length === 0 ? 'todas as vagas preenchidas.' : `${p.unfilled.length} vaga(s) sem preenchimento.`}
      {' '}Nada foi salvo ainda.
      {!p.exhaustive && <p className="muted small">A busca atingiu o limite de tentativas; pode existir distribuição melhor. Tente sortear novamente.</p>}
      {p.skipped.length > 0 && <p className="muted small">Serviços ignorados: {p.skipped.map((s) => s.reason).join('; ')}.</p>}
      {p.unfilled.length > 0 && (
        <details className="alert alert-warn">
          <summary><strong>Ver as {p.unfilled.length} vaga(s) sem preenchimento e as causas</strong> (nenhuma regra foi burlada)</summary>
          <ul>{p.unfilled.map((u) => (
            <li key={u.entryId + u.role}><strong>{u.description}</strong>
              <ul>{u.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
            </li>
          ))}</ul>
          <p className="small">Você pode salvar como rascunho incompleto e completar depois; a confirmação fica bloqueada até preencher todas as vagas.</p>
        </details>
      )}
    </div>
  );
}

function ReasonDialog({ title, label, onClose, onOk, danger }: { title: string; label: string; onClose: () => void; onOk: (r: string) => Promise<void>; danger?: boolean }) {
  const [r, setR] = useState('');
  return (
    <Modal title={title} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Voltar</button>
      <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={!r.trim()} onClick={() => void onOk(r.trim())}>Confirmar</button>
    </>}>
      <Field label={label}><textarea rows={3} value={r} onChange={(e) => setR(e.target.value)} maxLength={500} /></Field>
    </Modal>
  );
}

function AuditDialog({ scheduleId, onClose }: { scheduleId: number; onClose: () => void }) {
  const [rows, setRows] = useState<{ id: number; at: string; username: string; action: string; reason: string | null; summary: string }[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { get<typeof rows>(`/api/schedules/${scheduleId}/audit`).then(setRows).catch((e) => setErr(e.message)); }, [scheduleId]);
  return (
    <Modal title="Registro de alterações" onClose={onClose} wide>
      {err && <div className="alert alert-err">{err}</div>}
      {!rows ? <p>Carregando…</p> : rows.length === 0 ? <Empty>Sem registros.</Empty> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Quando</th><th>Usuário</th><th>Ação</th><th>Motivo</th><th>Detalhes</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}><td className="nowrap">{fmtDateTime(r.at)}</td><td>{r.username}</td><td>{r.action}</td><td>{r.reason}</td><td className="pre">{r.summary}</td></tr>
          ))}</tbody>
        </table></div>
      )}
    </Modal>
  );
}
