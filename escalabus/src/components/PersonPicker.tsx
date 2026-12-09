import { useMemo, useState } from 'react';
import type { Person } from '../../shared/types';

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const ROLE: Record<string, string> = { motorista: 'Motorista', cobrador: 'Cobrador' };

/** Escolhe uma pessoa do cadastro: busca por nome, filtro por função e lista para tocar. */
export function PersonPicker({ people, value, onChange }: { people: Person[]; value: Person | null; onChange: (p: Person | null) => void }) {
  const [q, setQ] = useState('');
  const [role, setRole] = useState<'todos' | 'motorista' | 'cobrador'>('todos');
  const list = useMemo(() => {
    const t = norm(q.trim());
    return people
      .filter((p) => role === 'todos' || p.role === role)
      .filter((p) => !t || norm(p.name).includes(t) || norm(p.cargo ?? '').includes(t) || (p.whatsapp ?? '').includes(t))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [people, q, role]);

  if (value) {
    return (
      <div className="pp-picked">
        <span className="avatar">{initials(value.name)}</span>
        <div className="pp-info"><b>{value.name}</b><span>{value.cargo || ROLE[value.role] || value.role}{value.shiftName ? ` · ${value.shiftName}` : ''}</span></div>
        <button type="button" className="btn btn-sm" onClick={() => onChange(null)}>Trocar</button>
      </div>
    );
  }

  return (
    <div className="pp">
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar no cadastro de pessoas" aria-label="Buscar pessoa" />
      <div className="pp-chips" role="tablist">
        {(['todos', 'motorista', 'cobrador'] as const).map((r) => (
          <button key={r} type="button" className={role === r ? 'active' : ''} onClick={() => setRole(r)}>
            {r === 'todos' ? 'Todos' : r === 'motorista' ? 'Motoristas' : 'Cobradores'}
          </button>
        ))}
        <span className="pp-count">{list.length}</span>
      </div>
      <ul className="pp-list">
        {list.length === 0 && <li className="pp-empty">Ninguém encontrado no cadastro.</li>}
        {list.slice(0, 80).map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => { onChange(p); setQ(''); }}>
              <span className="avatar">{initials(p.name)}</span>
              <span className="pp-info"><b>{p.name}</b><span>{p.cargo || ROLE[p.role] || p.role}{p.shiftName ? ` · ${p.shiftName}` : ''}</span></span>
            </button>
          </li>
        ))}
        {list.length > 80 && <li className="pp-empty">Mais {list.length - 80}… refine a busca.</li>}
      </ul>
    </div>
  );
}
