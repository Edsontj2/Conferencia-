import { useEffect, useState } from 'react';
import { dayLabel, fmtDate } from '../../shared/time';

export type OffReason = 'ferias' | 'ausencia' | 'sobra' | 'fixa' | 'rodizio';
export interface OffItem { id: number; name: string; role: string; reason: OffReason; detail: string }

const REASON: Record<OffReason, string> = { ferias: 'Férias', ausencia: 'Ausência', sobra: 'Sobra', fixa: 'Folga fixa', rodizio: 'Rodízio 5x2' };

/** Quem folga em cada dia (e por quê), em ordem alfabética, separado por função. */
export function OffPanel({ off, dates, day }: { off?: Record<string, OffItem[]>; dates: string[]; day?: number }) {
  const [i, setI] = useState(day ?? 0);
  useEffect(() => { if (day != null) setI(day); }, [day]);
  if (!off) return null;
  const date = dates[Math.min(i, dates.length - 1)];
  const list = off[date] ?? [];
  const byRole = (r: string) => list.filter((x) => x.role === r);
  return (
    <section className="card off-panel" aria-label="Quem folga">
      <div className="off-head">
        <h3>Quem folga</h3>
        <div className="off-days" role="tablist">{dates.map((d, k) => (
          <button key={d} role="tab" aria-selected={k === i} className={k === i ? 'on' : ''} onClick={() => setI(k)}>
            {dayLabel(d).slice(0, 3)} {fmtDate(d).slice(0, 5)} <span className="count">{(off[d] ?? []).length}</span>
          </button>
        ))}</div>
      </div>
      {list.length === 0 ? <p className="muted small">Ninguém de folga em {dayLabel(date).toLowerCase()} {fmtDate(date)}.</p> : (
        <div className="off-cols">{(['motorista', 'cobrador'] as const).map((r) => byRole(r).length > 0 && (
          <div key={r}>
            <div className="off-role">{r === 'motorista' ? 'Motoristas' : 'Cobradores'} ({byRole(r).length})</div>
            <ul className="off-list">{byRole(r).map((x) => (
              <li key={x.id}><span>{x.name}</span><span className={`off-badge off-${x.reason}`} title={x.detail || undefined}>{REASON[x.reason]}{x.detail ? ` · ${x.detail}` : ''}</span></li>
            ))}</ul>
          </div>
        ))}</div>
      )}
    </section>
  );
}
