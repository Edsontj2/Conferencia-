import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../state';
import { Icon } from './Icons';

export interface SearchPage { to: string; label: string; icon: () => ReactNode; external?: boolean }
interface Hit { key: string; group: string; label: string; hint?: string; icon: () => ReactNode; run: () => void }

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
/** Todas as palavras digitadas aparecem no texto (em qualquer ordem). */
const matches = (text: string, words: string[]) => { const t = norm(text); return words.every((w) => t.includes(w)); };

/** Abre o chat do assistente já com a pergunta enviada. */
export const askAssistant = (text: string) => window.dispatchEvent(new CustomEvent('escalabus:assistant-ask', { detail: { text } }));

/**
 * Busca do topo: telas, pessoas, linhas e ônibus enquanto digita, mais "perguntar ao assistente".
 * Setas escolhem, Enter abre, Esc fecha.
 */
export function GlobalSearch({ pages }: { pages: SearchPage[] }) {
  const { catalog } = useApp();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const hits = useMemo<Hit[]>(() => {
    const words = norm(q).split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const done = (fn: () => void) => () => { fn(); setQ(''); setOpen(false); input.current?.blur(); };
    const out: Hit[] = [];
    for (const p of pages.filter((x) => matches(x.label, words)).slice(0, 5)) {
      out.push({ key: `p${p.to}`, group: 'Telas', label: p.label, icon: p.icon, run: done(() => (p.external ? window.open(p.to, '_blank', 'noopener') : nav(p.to))) });
    }
    for (const p of (catalog?.people ?? []).filter((x) => matches(x.name, words)).slice(0, 6)) {
      out.push({ key: `pe${p.id}`, group: 'Pessoas', label: p.name, hint: `${p.role}${p.shiftName ? ` · ${p.shiftName}` : ''}${p.active ? '' : ' · inativo'}`, icon: Icon.people, run: done(() => nav(`/pessoas?q=${encodeURIComponent(p.name)}`)) });
    }
    for (const l of (catalog?.lines ?? []).filter((x) => matches(`${x.code} ${x.description ?? ''}`, words)).slice(0, 5)) {
      out.push({ key: `l${l.id}`, group: 'Linhas', label: `Linha ${l.code}`, hint: l.description ?? undefined, icon: Icon.route, run: done(() => nav(`/linhas?q=${encodeURIComponent(l.code)}`)) });
    }
    for (const b of (catalog?.buses ?? []).filter((x) => matches(`${x.fleetNumber} ${x.plate}`, words)).slice(0, 4)) {
      out.push({ key: `b${b.id}`, group: 'Ônibus', label: `Carro ${b.fleetNumber}`, hint: b.plate || undefined, icon: Icon.bus, run: done(() => nav(`/onibus?q=${encodeURIComponent(b.fleetNumber)}`)) });
    }
    const text = q.trim();
    if (text.length >= 3) out.push({ key: 'ai', group: 'Assistente', label: `Perguntar: "${text}"`, icon: Icon.chat, run: done(() => askAssistant(text)) });
    return out;
  }, [q, pages, catalog, nav]);

  const cur = Math.min(sel, Math.max(0, hits.length - 1));
  const show = open && q.trim() !== '';

  return (
    <div className="gs" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false); }}>
      <form className="tb-search" role="search" onSubmit={(e) => { e.preventDefault(); hits[cur]?.run(); }}>
        <Icon.search />
        <input ref={input} value={q} placeholder="Buscar telas, pessoas, linhas… ou pergunte" aria-label="Buscar"
          role="combobox" aria-expanded={show} aria-controls="gs-list" aria-autocomplete="list"
          onChange={(e) => { setQ(e.target.value); setSel(0); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, hits.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
            else if (e.key === 'Escape') { setOpen(false); input.current?.blur(); }
          }} />
        {q && <button type="button" className="gs-clear" aria-label="Limpar" onClick={() => { setQ(''); input.current?.focus(); }}>✕</button>}
      </form>
      {show && (
        <div className="gs-list" id="gs-list" role="listbox">
          {hits.length === 0 && <div className="gs-empty">Nada encontrado.</div>}
          {hits.map((h, i) => (
            <div key={h.key}>
              {(i === 0 || hits[i - 1].group !== h.group) && <div className="gs-group">{h.group}</div>}
              <button type="button" role="option" aria-selected={i === cur} className={`gs-item ${i === cur ? 'on' : ''}`}
                onMouseEnter={() => setSel(i)} onMouseDown={(e) => e.preventDefault()} onClick={h.run}>
                <span className="gs-ico"><h.icon /></span>
                <span className="gs-text"><b>{h.label}</b>{h.hint && <small>{h.hint}</small>}</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
