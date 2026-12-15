import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import jspreadsheet from 'jspreadsheet-ce';
import 'jspreadsheet-ce/dist/jspreadsheet.css';
import 'jsuites/dist/jsuites.css';
import { ApiError, get, send } from '../api';
import { useApp } from '../state';
import { PageHeader } from '../components/PageHeader';
import { Icon } from '../components/Icons';
import { IssuesPanel, Modal } from '../components/ui';
import { openAssistant } from '../components/AssistantPanel';
import { OffPanel, type OffItem } from '../components/OffPanel';
import type { Issue, WeekEntry, WeekSchedule } from '../../shared/types';
import { addDays, dayLabel, fmtDate, fmtHours, serviceMinutes, todayLocal } from '../../shared/time';
import { mondayOf, newWeekId, weekDates } from '../../shared/week';
import { downloadBlob, renderSheetsPng, type ImageSheet } from '../lib/scheduleImage';

interface WeekData { monday: string; schedule: WeekSchedule | null; issues: Issue[]; settings: { regime?: string; dailyHours?: number }; off?: Record<string, OffItem[]> }

jspreadsheet.setDictionary({
  'Insert a new column before': 'Inserir coluna antes', 'Insert a new column after': 'Inserir coluna depois', 'Delete selected columns': 'Excluir colunas',
  'Rename this column': 'Renomear coluna', 'Order ascending': 'Ordenar crescente', 'Order descending': 'Ordenar decrescente',
  'Insert a new row before': 'Inserir linha acima', 'Insert a new row after': 'Inserir linha abaixo', 'Delete selected rows': 'Excluir linhas selecionadas',
  'Copy': 'Copiar', 'Paste': 'Colar', 'Save as': 'Salvar como', 'About': 'Sobre', 'Comments': 'Comentário', 'Clear comments': 'Limpar comentários',
  'Are you sure to delete the selected rows?': 'Excluir as linhas selecionadas?', 'Are you sure to delete the selected columns?': 'Excluir as colunas selecionadas?',
  'Search': 'Procurar', 'No records found': 'Nada encontrado', 'Merge the selected cells': 'Mesclar células', 'Column name': 'Nome da coluna',
  'This action will clear your search results. Are you sure?': 'Isto limpa a busca. Continuar?',
  'This action will destroy any existing merged cells. Are you sure?': 'Isto desfaz células mescladas. Continuar?',
});

// colunas da planilha (iguais às da folha de papel)
const C = { seq: 0, bus: 1, start: 2, line: 3, end: 4, hours: 5, driver: 6, conductor: 7, note: 8, id: 9, service: 10, pinned: 11 } as const;
type Cell = string | number | boolean | null | undefined;
const s = (v: Cell) => (v == null ? '' : String(v)).trim();
const normHM = (v: string) => {
  const m = /^(\d{1,2})\s*[:hH.]?\s*(\d{2})$/.exec(v.trim());
  if (!m) return v.trim();
  return `${m[1].padStart(2, '0')}:${m[2]}`;
};
const hoursOf = (a: string, b: string) => { const m = serviceMinutes(a, b); return m ? fmtHours(m) : ''; };

function toRows(entries: WeekEntry[], date: string): Cell[][] {
  return entries.filter((e) => e.date === date).map((e) => [
    e.seq, e.busFleet, e.startTime, e.lineCode, e.endTime, hoursOf(e.startTime, e.endTime), e.driverName, e.conductorName, e.note ?? '', e.id, e.serviceId ?? '', e.pinned ? 1 : 0,
  ]);
}
function fromRows(rows: Cell[][], date: string, prev: Map<string, WeekEntry>): WeekEntry[] {
  const out: WeekEntry[] = [];
  for (const r of rows) {
    const vals = [C.seq, C.bus, C.start, C.line, C.end, C.driver, C.conductor].map((i) => s(r[i]));
    if (vals.every((v) => !v)) continue;
    const id = s(r[C.id]) || newWeekId();
    const old = prev.get(id);
    const driverName = s(r[C.driver]).toUpperCase(); const conductorName = s(r[C.conductor]).toUpperCase();
    out.push({
      id, date, serviceId: s(r[C.service]) ? Number(r[C.service]) : null, seq: s(r[C.seq]), busFleet: s(r[C.bus]),
      startTime: normHM(s(r[C.start])), lineCode: s(r[C.line]), endTime: normHM(s(r[C.end])), shiftName: old?.shiftName ?? '',
      driverId: old && old.driverName === driverName ? old.driverId : null, driverName,
      conductorId: old && old.conductorName === conductorName ? old.conductorId : null, conductorName,
      pinned: s(r[C.pinned]) === '1', note: s(r[C.note]),
    });
  }
  return out;
}

export function SemanaPage() {
  const { catalog, online, toast, me } = useApp();
  const [params, setParams] = useSearchParams();
  const monday = mondayOf(params.get('semana') || todayLocal());
  const dates = useMemo(() => weekDates(monday), [monday]);
  const [data, setData] = useState<WeekData | null>(null);
  const [entries, setEntries] = useState<WeekEntry[]>([]);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [rev, setRev] = useState(0); // recria a planilha quando os dados mudam por fora (gerar, carregar)
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [activeDay, setActiveDay] = useState(0);
  const [pickDays, setPickDays] = useState<string[] | null>(null); // gerar só alguns dias (modal)

  const load = useCallback(async () => {
    setErr(null);
    try {
      const d = await get<WeekData>(`/api/week/${monday}`);
      setData(d); setEntries(d.schedule?.entries ?? []); setIssues(d.issues); setDirty(false); setRev((x) => x + 1);
    } catch (e) { setErr((e as Error).message); }
  }, [monday]);
  useEffect(() => { void load(); }, [load]);
  // o assistente (chat flutuante) salvou um rascunho desta semana: recarrega
  useEffect(() => {
    const h = (e: Event) => {
      if ((e as CustomEvent<{ monday: string }>).detail?.monday !== monday) return;
      if (dirty && !confirm('O assistente alterou a escala desta semana. Recarregar e descartar as suas alterações não salvas?')) return;
      void load();
    };
    window.addEventListener('escalabus:week-changed', h);
    return () => window.removeEventListener('escalabus:week-changed', h);
  }, [monday, dirty, load]);

  // validação ao editar (com atraso, para não chamar o servidor a cada tecla)
  const vTimer = useRef<number | undefined>(undefined);
  const onSheetChange = useCallback((next: WeekEntry[]) => {
    setEntries(next); setDirty(true);
    window.clearTimeout(vTimer.current);
    vTimer.current = window.setTimeout(async () => {
      try { setIssues((await send<{ issues: Issue[] }>('POST', '/api/week/validate', { monday, entries: next })).issues); } catch { /* offline */ }
    }, 700);
  }, [monday]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setErr(null);
    try { await fn(); } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
      if (e instanceof ApiError && e.details?.issues) setIssues(e.details.issues);
    } finally { setBusy(null); }
  };
  const schedule = data?.schedule ?? null;
  const save = () => run('Salvando…', async () => {
    const body = { entries, notes: schedule?.notes ?? null };
    const out = schedule
      ? await send<WeekSchedule>('PUT', `/api/week/${schedule.id}`, { ...body, version: schedule.version })
      : await send<WeekSchedule>('POST', '/api/week', { ...body, monday });
    toast('Escala da semana salva.');
    await load();
    void out;
  });
  const generate = () => {
    if (entries.length && !confirm('Gerar de novo substitui a escala da tela (as alterações não salvas serão perdidas). Continuar?')) return;
    void run('Montando a escala…', async () => {
      const r = await send<{ entries: WeekEntry[]; issues: Issue[]; unfilled: number; basedOn: string | null; kept: number; changed: number }>('POST', '/api/week/generate', { monday, seed: Date.now() % 2147483647 });
      setEntries(r.entries); setIssues(r.issues); setDirty(true); setRev((x) => x + 1);
      const base = r.basedOn ? `Partiu da semana de ${fmtDate(r.basedOn)}: ${r.kept} vaga(s) repetidas${r.changed ? `, ${r.changed} mudaram por regra (folga, ausência, sobra, turno)` : ''}. ` : '';
      toast(base + (r.unfilled ? `${r.unfilled} vaga(s) sem gente disponível.` : 'Todas as vagas preenchidas. Revise e salve.'));
    });
  };
  /** Segunda a domingo de uma vez: escala da semana + fim de semana, cada pessoa no limite do regime (5 dias no 5x2). */
  const generateFull = () => {
    if ((entries.length || dirty) && !confirm('Gerar a semana completa (segunda a domingo) substitui o rascunho da semana e o do fim de semana. Escalas confirmadas não são alteradas. Continuar?')) return;
    void run('Montando segunda a domingo…', async () => {
      const r = await send<{ notes: string[]; week: { unfilled: number } | null; weekend: { entries: number; unfilled: number } | null; limit: number; regime: string; people: number; full: number; over: number }>(
        'POST', '/api/week/full', { monday, seed: Date.now() % 2147483647 });
      await load();
      window.dispatchEvent(new CustomEvent('escalabus:weekend-changed', { detail: { saturday: addDays(monday, 5) } }));
      const vac = (r.week?.unfilled ?? 0) + (r.weekend?.unfilled ?? 0);
      toast([
        `Semana completa salva como rascunho (seg a dom, ${r.regime}).`,
        `${r.people} pessoa(s) escalada(s), ${r.full} com ${r.limit} dias${r.over ? `, ${r.over} acima do limite` : ''}.`,
        vac ? `${vac} vaga(s) sem gente disponível.` : 'Todas as vagas preenchidas.',
        ...r.notes,
      ].join(' '), r.over || r.notes.some((n) => n.includes('não foi salvo')) ? 'err' : undefined);
    });
  };

  /** Abre a escolha de dias: por padrão, os dias desta semana depois de hoje (ou a semana toda, se ainda não começou). */
  const openPickDays = () => {
    const today = todayLocal();
    const later = dates.filter((d) => d > today);
    setPickDays(later.length && later.length < dates.length ? later : [...dates]);
  };
  const generateDays = (days: string[]) => run('Montando os dias escolhidos…', async () => {
    const r = await send<{ entries: WeekEntry[]; issues: Issue[]; unfilled: number; changed: number; days: string[] }>('POST', '/api/week/generate', { monday, days, entries, seed: Date.now() % 2147483647 });
    setEntries(r.entries); setIssues(r.issues); setDirty(true); setRev((x) => x + 1); setPickDays(null);
    const which = r.days.map((d) => dayLabel(d).toLowerCase()).join(', ');
    toast(`Gerado só ${which}: ${r.changed} troca(s) por falta/sobra/férias${r.unfilled ? `, ${r.unfilled} vaga(s) sem gente disponível` : ''}. Os outros dias ficaram iguais. Revise e salve.`);
  });

  const confirmWeek = () => run('Confirmando…', async () => {
    if (dirty) await save();
    if (!schedule) throw new Error('Salve a escala antes de confirmar.');
    await send('POST', `/api/week/${schedule.id}/confirm`);
    toast('Escala da semana confirmada.'); await load();
  });
  const reopen = () => run('Reabrindo…', async () => { await send('POST', `/api/week/${schedule!.id}/reopen`); await load(); });
  const discard = () => {
    if (!schedule || !confirm('Cancelar esta escala da semana? Ela sai da tela e do app da equipe.')) return;
    void run('Cancelando…', async () => { await send('POST', `/api/week/${schedule.id}/cancel`); toast('Escala cancelada.'); await load(); });
  };

  const sheetsFor = (idx: number[]): ImageSheet[] => idx.map((i) => {
    const date = dates[i];
    return {
      title: `ESCALA ${dayLabel(date).toUpperCase()} ${fmtDate(date).replace(/\//g, '-')}`,
      subtitle: catalog?.settings.companyName,
      rows: entries.filter((e) => e.date === date).map((e) => ({
        seq: e.seq, bus: e.busFleet, start: e.startTime, line: e.lineCode, end: e.endTime, hours: hoursOf(e.startTime, e.endTime),
        driver: e.driverName, conductor: e.conductorName, mark: !e.driverName || !e.conductorName ? 'vacancy' : undefined,
      })),
    };
  });
  const image = (which: 'day' | 'week') => run('Gerando imagem…', async () => {
    const idx = which === 'day' ? [activeDay] : [0, 1, 2, 3, 4];
    const blob = await renderSheetsPng(sheetsFor(idx), `Gerada em ${new Date().toLocaleString('pt-BR')} · EscalaBus`);
    downloadBlob(blob, which === 'day' ? `escala-${dates[activeDay]}.png` : `escala-semana-${monday}.png`);
  });

  // Ctrl+S salva
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (dirty && online) void save(); } };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const people = catalog?.people ?? [];
  const drivers = useMemo(() => people.filter((p) => p.active && p.role === 'motorista').map((p) => p.name).sort(), [people]);
  const conductors = useMemo(() => people.filter((p) => p.active && p.role === 'cobrador').map((p) => p.name).sort(), [people]);
  const errors = issues.filter((i) => i.severity === 'error').length;
  const vacancies = issues.filter((i) => i.code === 'VACANCY').length;
  const overtime = issues.filter((i) => i.code === 'OVERTIME').length;
  const status = schedule?.status;
  const goWeek = (d: number) => {
    if (dirty && !confirm('Sair sem salvar as alterações?')) return;
    setParams({ semana: addDays(monday, d * 7) });
  };

  return (
    <div className="semana">
      <PageHeader title="Escala da semana" subtitle={`Segunda ${fmtDate(monday)} a sexta ${fmtDate(addDays(monday, 4))} · regime ${data?.settings.regime ?? '6x1'} · jornada ${data?.settings.dailyHours ?? 6}h`}
        right={<>
          <button className="btn" onClick={() => goWeek(-1)} title="Semana anterior"><Icon.chevronLeft /></button>
          <input type="date" className="week-pick" value={monday} onChange={(e) => e.target.value && setParams({ semana: mondayOf(e.target.value) })} />
          <button className="btn" onClick={() => goWeek(1)} title="Próxima semana"><Icon.chevronRight /></button>
        </>} />

      <div className="wk-bar">
        <div className="wk-status">
          {status ? <span className={`badge badge-${status}`}>{status === 'confirmada' ? 'Confirmada' : 'Rascunho'}</span> : <span className="badge badge-off">Sem escala</span>}
          {schedule && <span className="muted small">{schedule.source === 'assistente' ? 'montada pelo assistente' : schedule.source === 'automatico' ? 'montada automaticamente (segunda-feira)' : 'manual'} · atualizada por {schedule.updatedBy ?? '—'}</span>}
          {dirty && <span className="badge badge-rascunho">Alterações não salvas</span>}
          {busy && <span className="muted small">{busy}</span>}
        </div>
        <div className="wk-actions">
          <button className="btn btn-ai" disabled={!online} onClick={openAssistant}><Icon.chat /> Assistente</button>
          <button className="btn" disabled={!online || !!busy || status === 'confirmada'} onClick={generate}><Icon.shuffle /> Gerar automaticamente</button>
          <button className="btn btn-primary" disabled={!online || !!busy || status === 'confirmada'} onClick={generateFull} title="Gera e salva a escala da semana e a do fim de semana juntas, respeitando o regime (5 dias trabalhados de 7 no 5x2)"><Icon.calendar /> Gerar semana completa</button>
          <button className="btn" disabled={!online || !!busy || status === 'confirmada'} onClick={openPickDays} title="Gerar só alguns dias (ex.: quinta e sexta) sem mexer nos outros"><Icon.calendar /> Gerar dias</button>
          <button className="btn" disabled={!entries.length || !!busy} onClick={() => void image('day')}><Icon.image /> Imagem do dia</button>
          <button className="btn" disabled={!entries.length || !!busy} onClick={() => void image('week')}><Icon.image /> Imagem da semana</button>
          {status === 'confirmada'
            ? <button className="btn" disabled={!online || !!busy} onClick={() => void reopen()}>Reabrir para editar</button>
            : <button className="btn btn-success" disabled={!online || !!busy || !entries.length} onClick={() => void confirmWeek()}><Icon.check /> Confirmar</button>}
          {schedule && me?.isAdmin && <button className="btn btn-danger-ghost" disabled={!online || !!busy} onClick={discard}><Icon.trash /> Cancelar</button>}
          <button className="btn btn-primary" disabled={!online || !!busy || !dirty || status === 'confirmada'} onClick={() => void save()} title="Ctrl+S">Salvar</button>
        </div>
      </div>
      {err && <div className="alert alert-err">{err}</div>}

      <div className="wk-kpis">
        <div><strong>{entries.length}</strong><span>serviços</span></div>
        <div className={vacancies ? 'warn' : ''}><strong>{vacancies}</strong><span>vagas vazias</span></div>
        <div className={errors ? 'bad' : ''}><strong>{errors}</strong><span>erros</span></div>
        <div><strong>{overtime}</strong><span>pessoas com hora extra</span></div>
      </div>

      {data && !entries.length && !busy && (
        <div className="empty">
          Ainda não há escala desta semana. Use <b>Gerar automaticamente</b>, peça ao <b>Assistente</b> ou digite/cole direto na planilha abaixo.
        </div>
      )}
      {data && (
        <WeekSheet key={`${monday}-${rev}`} dates={dates} entries={entries} issues={issues} readOnly={status === 'confirmada'}
          drivers={drivers} conductors={conductors} onChange={onSheetChange} onDay={setActiveDay} />
      )}
      <p className="muted small" style={{ marginTop: '.5rem' }}>
        Funciona como no Excel: setas, Tab e Enter navegam; Ctrl+C / Ctrl+V copiam e colam (inclusive do Excel); Ctrl+Z / Ctrl+Y desfazem e refazem;
        arraste o canto da célula para copiar para baixo; clique com o botão direito para inserir/excluir linhas ou ordenar; Ctrl+S salva.
        Cores: <span className="wk-legend bad">erro</span> <span className="wk-legend warn">aviso</span> <span className="wk-legend vac">vaga vazia</span> <span className="wk-legend pin">fixado a pedido</span>
      </p>
      {data?.off && <OffPanel off={data.off} dates={dates} day={activeDay} />}
      {issues.length > 0 && <IssuesPanel issues={issues} />}
      {pickDays && (
        <Modal title="Gerar só alguns dias" onClose={() => setPickDays(null)} footer={<>
          <button className="btn" onClick={() => setPickDays(null)}>Cancelar</button>
          <button className="btn btn-primary" disabled={!pickDays.length || !!busy} onClick={() => void generateDays(pickDays)}><Icon.shuffle /> Gerar {pickDays.length} dia(s)</button>
        </>}>
          <p className="muted small">Use quando alguém faltar no meio da semana (atestado, férias). Registre a falta em <b>Faltas e sobras</b> e gere só os dias afetados:
            quem já está escalado continua, sai só quem tem falta, sobra ou férias, e as vagas são cobertas (primeiro quem dobra, depois as pessoas normais e por último o folguista).
            Os outros dias não mudam.</p>
          <div className="dow-pick days-pick">{dates.map((d) => {
            const on = pickDays.includes(d);
            return <button type="button" key={d} className={on ? 'on' : ''} onClick={() => setPickDays(on ? pickDays.filter((x) => x !== d) : [...pickDays, d].sort())}>{dayLabel(d).slice(0, 3)} {fmtDate(d).slice(0, 5)}</button>;
          })}</div>
        </Modal>
      )}
    </div>
  );
}

/* ---------------- Planilha (uma aba por dia) ---------------- */
/**
 * Editor de nome: texto livre (aceita colar do Excel qualquer nome) com sugestões do cadastro.
 * Nomes que não estão no cadastro ficam como digitados e aparecem como aviso.
 */
export function nameEditor(listId: string) {
  return {
    createCell: (cell: HTMLTableCellElement, value: Cell) => { cell.textContent = s(value).toUpperCase(); return cell; },
    updateCell: (cell: HTMLTableCellElement, value: Cell) => { const v = s(value).toUpperCase(); cell.textContent = v; return v; },
    openEditor: (cell: HTMLTableCellElement, value: Cell, _x: number, _y: number, instance: { closeEditor: (c: HTMLTableCellElement, save: boolean) => void }, _o: unknown, e?: Event) => {
      const input = document.createElement('input');
      input.className = 'jss-name-input';
      input.setAttribute('list', listId);
      // aberto digitando: começa vazio (a tecla cai no campo); aberto com duplo clique/F2: mantém o valor
      input.value = e instanceof KeyboardEvent && e.key.length === 1 ? '' : s(value);
      cell.classList.add('editor');
      cell.textContent = '';
      cell.appendChild(input);
      input.focus();
      input.addEventListener('blur', () => { if (cell.contains(input)) instance.closeEditor(cell, true); });
    },
    closeEditor: (cell: HTMLTableCellElement, save: boolean) => {
      const input = cell.querySelector('input');
      const v = (input?.value ?? '').trim().toUpperCase();
      cell.classList.remove('editor');
      return save ? v : undefined;
    },
  };
}

function WeekSheet({ dates, entries, issues, readOnly, drivers, conductors, onChange, onDay }: {
  dates: string[]; entries: WeekEntry[]; issues: Issue[]; readOnly: boolean; drivers: string[]; conductors: string[];
  onChange: (e: WeekEntry[]) => void; onDay: (i: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const sheets = useRef<ReturnType<typeof jspreadsheet> | null>(null);
  const prev = useRef(new Map(entries.map((e) => [e.id, e])));
  const guard = useRef(false);

  const collect = useCallback(() => {
    const ws = sheets.current;
    if (!ws) return [];
    const all: WeekEntry[] = [];
    ws.forEach((w, i) => {
      const rows = w.getData() as Cell[][];
      const list = fromRows(rows, dates[i], prev.current);
      // linhas novas recebem um id fixo (gravado na coluna oculta)
      let k = 0;
      guard.current = true;
      rows.forEach((r, y) => {
        const filled = [C.seq, C.bus, C.start, C.line, C.end, C.driver, C.conductor].some((c) => s(r[c]));
        if (!filled) return;
        const e = list[k++];
        if (e && s(r[C.id]) !== e.id) { const ih = w.ignoreHistory; w.ignoreHistory = true; w.setValueFromCoords(C.id, y, e.id, true); w.ignoreHistory = ih; }
      });
      guard.current = false;
      all.push(...list);
    });
    prev.current = new Map(all.map((e) => [e.id, e]));
    return all;
  }, [dates]);

  useEffect(() => {
    if (!host.current) return;
    const columns = [
      { title: 'SEQ', width: 56, align: 'center' as const },
      { title: 'CARRO', width: 86, align: 'center' as const },
      { title: 'HORA', width: 70, align: 'center' as const },
      { title: 'LINHA', width: 80, align: 'center' as const },
      { title: 'REND.', width: 70, align: 'center' as const },
      { title: 'JORNADA', width: 78, align: 'center' as const, readOnly: true },
      { title: 'MOTORISTA', width: 220, type: nameEditor('wk-drivers'), align: 'left' as const },
      { title: 'COBRADOR', width: 220, type: nameEditor('wk-conductors'), align: 'left' as const },
      { title: 'OBS.', width: 160, align: 'left' as const },
      { title: 'id', type: 'hidden' as const },
      { title: 'serviço', type: 'hidden' as const },
      { title: 'fixado', type: 'hidden' as const },
    ];
    const ws = jspreadsheet(host.current, {
      tabs: true,
      toolbar: !readOnly,
      worksheets: dates.map((d) => ({
        worksheetName: `${dayLabel(d)} ${fmtDate(d).slice(0, 5)}`,
        data: toRows(entries, d),
        columns,
        minDimensions: [12, Math.max(20, entries.filter((e) => e.date === d).length + 8)] as [number, number],
        tableOverflow: true, tableHeight: '62vh', tableWidth: '100%',
        columnSorting: true, search: true, filters: true, freezeColumns: 0,
        editable: !readOnly, allowInsertColumn: false, allowDeleteColumn: false, allowRenameColumn: false, allowManualInsertColumn: false,
      })),
      onchange: (w, _cell, x, y) => {
        if (guard.current) return;
        const col = Number(x);
        if (col === C.start || col === C.end) {
          // recalcula a jornada da linha
          const row = w.getRowData(Number(y)) as Cell[];
          guard.current = true;
          const ih = w.ignoreHistory; w.ignoreHistory = true;
          w.setValueFromCoords(C.hours, Number(y), hoursOf(normHM(s(row[C.start])), normHM(s(row[C.end]))), true);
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
    // aba ativa
    const tabs = host.current.querySelectorAll('.jtabs-headers > div');
    tabs.forEach((t, i) => t.addEventListener('click', () => onDay(i)));
    return () => { if (host.current) jspreadsheet.destroy(host.current as never, true); sheets.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // cores das células conforme os problemas
  useEffect(() => {
    const ws = sheets.current;
    if (!ws) return;
    const sev = new Map<string, string>();
    for (const i of issues) {
      if (!i.entryId || i.code === 'OVERTIME') continue;
      const k = `${i.entryId}|${i.role ?? ''}`;
      const v = i.code === 'VACANCY' ? 'vac' : i.severity === 'error' ? 'bad' : 'warn';
      if (sev.get(k) !== 'bad') sev.set(k, v);
    }
    const BG: Record<string, string> = { bad: '#fecaca', warn: '#fef3c7', vac: '#fee2e2', pin: '#dcfce7', '': '' };
    guard.current = true;
    ws.forEach((w) => {
      const rows = w.getData() as Cell[][];
      const styles: Record<string, string> = {};
      rows.forEach((r, y) => {
        const id = s(r[C.id]);
        const empty = [C.start, C.line, C.driver, C.conductor].every((i) => !s(r[i]));
        for (const [col, role] of [[C.driver, 'driver'], [C.conductor, 'conductor']] as const) {
          const k = sev.get(`${id}|${role}`) ?? (!empty && !s(r[col]) ? 'vac' : s(r[C.pinned]) === '1' ? 'pin' : '');
          styles[jspreadsheet.helpers.getCellNameFromCoords(col, y)] = `background-color:${BG[k] || 'transparent'}`;
        }
      });
      // cores não entram no histórico (Ctrl+Z desfaz só os valores)
      const prevIgnore = w.ignoreHistory;
      w.ignoreHistory = true;
      w.setStyle(styles, null, null, true);
      w.ignoreHistory = prevIgnore;
    });
    guard.current = false;
  }, [issues, entries]);

  return (
    <>
      <datalist id="wk-drivers">{drivers.map((n) => <option key={n} value={n} />)}</datalist>
      <datalist id="wk-conductors">{conductors.map((n) => <option key={n} value={n} />)}</datalist>
      <div ref={host} className="wk-sheet" />
    </>
  );
}
