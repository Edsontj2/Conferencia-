import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getCached } from '../api';
import { useApp } from '../state';
import { PageHeader } from '../components/PageHeader';
import { Icon } from '../components/Icons';
import { fmtDateTime, StatusBadge } from '../components/ui';
import type { ScheduleMeta, WeekendData } from '../types';
import { addDays, fmtDate, fmtHours, nextSaturday, sundayOf, todayLocal } from '../../shared/time';
import { mondayOf } from '../../shared/week';

export function InicioPage() {
  const { catalog } = useApp();
  const sat = nextSaturday(todayLocal());
  const [next, setNext] = useState<WeekendData | null>(null);
  const [recent, setRecent] = useState<ScheduleMeta[] | null>(null);

  useEffect(() => {
    getCached<WeekendData>(`/api/weekend/${sat}`).then((r) => setNext(r.data)).catch(() => setNext(null));
    getCached<ScheduleMeta[]>(`/api/schedules?from=${addDays(sat, -84)}`).then((r) => setRecent(r.data.slice(0, 6))).catch(() => setRecent([]));
  }, [sat]);

  const people = catalog?.people ?? [];
  const drivers = people.filter((p) => p.active && p.role === 'motorista').length;
  const conductors = people.filter((p) => p.active && p.role === 'cobrador').length;
  const svcSat = catalog?.services.filter((s) => s.active && s.weekday === 6).length ?? 0;
  const svcSun = catalog?.services.filter((s) => s.active && s.weekday === 0).length ?? 0;
  const s = next?.schedule;
  const open = s ? s.entries.reduce((n, e) => n + (e.driverId ? 0 : 1) + (e.conductorId ? 0 : 1), 0) : 0;
  const warnings = next?.issues.filter((i) => i.severity === 'warning') ?? [];

  const slots = s ? s.entries.length * 2 : 0;
  const pct = slots ? Math.round((100 * (slots - open)) / slots) : 0;

  return (
    <div className="dash">
      <PageHeader title="Visão geral" subtitle={`Horas da equipe e escalas${catalog ? ` · ${catalog.settings.companyName}` : ''}.`} />

      <div className="stats">
        <Stat to="/pessoas" tone="blue" icon={<Icon.people />} label="Motoristas ativos" value={drivers} />
        <Stat to="/pessoas" tone="amber" icon={<Icon.people />} label="Cobradores ativos" value={conductors} />
        <Stat to="/linhas" tone="violet" icon={<Icon.route />} label="Linhas ativas" value={catalog?.lines.filter((l) => l.active).length ?? 0} />
        <Stat to="/onibus" tone="green" icon={<Icon.bus />} label="Carros ativos" value={catalog?.buses.filter((b) => b.active).length ?? 0} />
        <Stat to="/servicos" tone="pink" icon={<Icon.clock />} label="Serviços dias úteis" value={catalog?.services.filter((x) => x.active && x.weekday !== 0 && x.weekday !== 6).length ?? 0} />
        <Stat to="/servicos" tone="cyan" icon={<Icon.calendar />} label="Serviços sáb / dom" value={`${svcSat} / ${svcSun}`} />
      </div>

      <div className="dash-grid">
        <section className="goal">
          <div className="goal-top">
            <span className="goal-eyebrow">Próximo fim de semana</span>
            {s ? <StatusBadge status={s.status} /> : <span className="badge badge-off">Sem escala</span>}
          </div>
          <h3>Sábado {fmtDate(sat)} e domingo {fmtDate(sundayOf(sat))}</h3>
          <p className="goal-sub">
            {s ? `${s.entries.length} serviços · atualizada ${fmtDateTime(s.updatedAt)}` : warnings[0]?.message ?? 'Ainda não gerada.'}
          </p>
          <div className="goal-bar"><span style={{ width: `${pct}%` }} /></div>
          <div className="goal-foot">
            <span>{s ? (open > 0 ? <><Icon.alert /> {open} vaga(s) sem preenchimento</> : <><Icon.check /> Todas as vagas preenchidas</>) : 'Gere a escala para começar'}</span>
            <strong>{pct}%</strong>
          </div>
          <div className="goal-actions">
            {s && <Link className="goal-link" to={`/relatorio?sabado=${sat}`}><Icon.report /> Relatório e WhatsApp</Link>}
            <Link className="goal-go" to={`/escala?sabado=${sat}`} aria-label={s ? 'Abrir escala' : 'Gerar escala'} title={s ? 'Abrir escala' : 'Gerar escala'}><Icon.arrowRight /></Link>
          </div>
        </section>

        <section className="card recent">
          <div className="card-head"><h3>Escalas recentes</h3><Link to="/historico" className="link">Ver todas</Link></div>
          {!recent ? <p className="muted">Carregando…</p> : recent.length === 0 ? <p className="muted">Nenhuma escala ainda.</p> : (
            <ul className="tasks">
              {recent.map((r) => (
                <li key={r.id}>
                  <Link to={`/escala?sabado=${r.saturday}`}>
                    <span className={`task-check ${r.status === 'confirmada' ? 'done' : ''}`}><Icon.check /></span>
                    <span className="task-text">
                      <strong>{fmtDate(r.saturday).slice(0, 5)} – {fmtDate(r.sunday)}</strong>
                      <small>{r.entryCount} serviços{r.openCount ? ` · ${r.openCount} incompletos` : ''}</small>
                    </span>
                    <StatusBadge status={r.status} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <HoursPanel />
    </div>
  );
}

function Stat({ to, icon, label, value, tone }: { to: string; icon: React.ReactNode; label: string; value: number | string; tone: string }) {
  return (
    <Link to={to} className={`stat card tone-${tone}`}>
      <span className="stat-icon">{icon}</span>
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
    </Link>
  );
}

interface HoursData {
  from: string; to: string; dailyHours: number; regime: string; services: number; vacancies: number;
  hours: { personId: number; name: string; role: string; days: number; minutes: number; overtime: number; services: number }[];
  idle: { id: number; name: string; role: string }[];
  quinzena: { id: number; name: string; until: string | null }[];
}

/** Painel de horas: semana atual (segunda a domingo) ou mês. */
function HoursPanel() {
  const [period, setPeriod] = useState<'semana' | 'proxima' | 'mes'>('semana');
  const [d, setD] = useState<HoursData | null>(null);
  const [q, setQ] = useState('');
  const [showAll, setShowAll] = useState(false);
  const today = todayLocal();
  const mon = mondayOf(today);
  const range = period === 'semana' ? [mon, addDays(mon, 6)] : period === 'proxima' ? [addDays(mon, 7), addDays(mon, 13)]
    : [`${today.slice(0, 7)}-01`, addDays(`${addDays(`${today.slice(0, 7)}-28`, 4).slice(0, 7)}-01`, -1)];
  useEffect(() => {
    setD(null);
    getCached<HoursData>(`/api/hours?from=${range[0]}&to=${range[1]}`).then((r) => setD(r.data)).catch(() => setD(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period]);
  const total = d?.hours.reduce((t, h) => t + h.minutes, 0) ?? 0;
  const extra = d?.hours.reduce((t, h) => t + h.overtime, 0) ?? 0;
  const withExtra = d?.hours.filter((h) => h.overtime > 0).length ?? 0;
  const max = Math.max(1, ...(d?.hours.map((h) => h.minutes) ?? [1]));
  const term = q.trim().toLowerCase();
  const list = (d?.hours ?? []).filter((h) => !term || h.name.toLowerCase().includes(term));
  const shown = showAll || term ? list : list.slice(0, 12);
  return (
    <section className="card hours">
      <div className="card-head">
        <h3>Horas da equipe</h3>
        <div className="seg">
          {([['semana', 'Esta semana'], ['proxima', 'Próxima semana'], ['mes', 'Este mês']] as const).map(([k, l]) => (
            <button key={k} className={period === k ? 'on' : ''} onClick={() => setPeriod(k)}>{l}</button>
          ))}
        </div>
      </div>
      <p className="muted small">{fmtDate(range[0])} a {fmtDate(range[1])} · escala da semana + fim de semana · regime {d?.regime ?? '—'} · jornada {d?.dailyHours ?? 6}h/dia (acima disso conta hora extra)</p>
      {!d ? <p className="muted">Carregando…</p> : (
        <>
          <div className="hours-kpis">
            <div><strong>{fmtHours(total)}</strong><span>horas escaladas</span></div>
            <div className={extra ? 'warn' : ''}><strong>{fmtHours(extra)}</strong><span>hora extra ({withExtra} pessoa{withExtra === 1 ? '' : 's'})</span></div>
            <div><strong>{d.hours.length}</strong><span>pessoas escaladas</span></div>
            <div className={d.vacancies ? 'warn' : ''}><strong>{d.vacancies}</strong><span>vagas vazias</span></div>
            <div><strong>{d.quinzena.length}</strong><span>em quinzena</span></div>
            <div><strong>{d.idle.length}</strong><span>sem escala no período</span></div>
          </div>
          {d.hours.length === 0 ? <p className="muted">Nenhuma escala no período. <Link to="/semana">Montar a escala da semana</Link></p> : (
            <>
              <label className="search" style={{ maxWidth: 320, margin: '.4rem 0 .6rem' }}><Icon.search /><input type="search" placeholder="Procurar pessoa…" value={q} onChange={(e) => setQ(e.target.value)} /></label>
              <div className="hours-list">
                {shown.map((h) => (
                  <div key={h.personId} className="hours-row">
                    <span className="hours-name">{h.name}<small>{h.role} · {h.days} dia(s) · {h.services} serviço(s)</small></span>
                    <span className="hours-bar"><span style={{ width: `${(100 * (h.minutes - h.overtime)) / max}%` }} /><span className="ot" style={{ width: `${(100 * h.overtime) / max}%` }} /></span>
                    <span className="hours-val">{fmtHours(h.minutes)}{h.overtime > 0 && <small> +{fmtHours(h.overtime)} extra</small>}</span>
                  </div>
                ))}
              </div>
              {!term && list.length > 12 && <button className="btn btn-sm" onClick={() => setShowAll((v) => !v)}>{showAll ? 'Mostrar menos' : `Ver todas (${list.length})`}</button>}
            </>
          )}
        </>
      )}
    </section>
  );
}
