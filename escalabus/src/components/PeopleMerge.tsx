import { useMemo, useState } from 'react';
import { ApiError, send } from '../api';
import { Modal } from './ui';
import { Icon } from './Icons';
import { PersonPicker } from './PersonPicker';
import { nameSimilarity, similarPairs } from '../../shared/names';
import { ROLE_LABEL, type Person } from '../../shared/types';

interface MergeOut { keep: { id: number; name: string }; dropped: string; schedules: number; imported: number; occurrences: number; accounts: number }
const level = (s: number) => (s >= 0.95 ? 'quase igual' : s >= 0.85 ? 'muito parecido' : s >= 0.7 ? 'provável' : 'parecido');
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

/**
 * Ligar dois cadastros da mesma pessoa (ex.: EDSON JUNIOR = EDSON TEIXEIRA): mostra os nomes parecidos,
 * deixa procurar qualquer outra pessoa da mesma função e escolher qual nome fica.
 */
export function MergeDialog({ person, people, usage, initialOther, onClose, onDone }: {
  person: Person; people: Person[]; usage: Record<number, number>; initialOther?: Person | null;
  onClose: () => void; onDone: (r: MergeOut) => void;
}) {
  const [other, setOther] = useState<Person | null>(initialOther ?? null);
  const [keepId, setKeepId] = useState<number>(() => {
    if (!initialOther) return person.id;
    return (usage[initialOther.id] ?? 0) > (usage[person.id] ?? 0) ? initialOther.id : person.id;
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const sameRole = useMemo(() => people.filter((p) => p.id !== person.id && p.role === person.role), [people, person]);
  const similar = useMemo(() => sameRole.map((p) => ({ p, s: nameSimilarity(person.name, p.name) })).filter((x) => x.s >= 0.4)
    .sort((a, b) => b.s - a.s).slice(0, 8), [sameRole, person]);

  const pick = (p: Person | null) => {
    setOther(p); setErr(null);
    if (p) setKeepId((usage[p.id] ?? 0) > (usage[person.id] ?? 0) ? p.id : person.id);
  };
  const keep = other && keepId === other.id ? other : person;
  const drop = other && keepId === other.id ? person : other;

  const go = async () => {
    if (!other || !drop) return;
    setBusy(true); setErr(null);
    try { onDone(await send<MergeOut>('POST', '/api/people/merge', { keep: keep.id, drop: drop.id })); }
    catch (e) { setErr(e instanceof ApiError ? e.message : (e as Error).message); } finally { setBusy(false); }
  };

  const card = (p: Person) => (
    <label key={p.id} className={`mg-card ${keepId === p.id ? 'on' : ''}`}>
      <input type="radio" name="keep" checked={keepId === p.id} onChange={() => setKeepId(p.id)} />
      <span className="avatar">{initials(p.name)}</span>
      <span className="mg-info"><b>{p.name}</b><small>{ROLE_LABEL[p.role]} · {p.shiftName} · {usage[p.id] ?? 0} escala(s){p.active ? '' : ' · inativo'}</small></span>
      {keepId === p.id && <span className="badge badge-ok">fica</span>}
    </label>
  );

  return (
    <Modal title="Ligar à mesma pessoa" onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Cancelar</button>
      <button className="btn btn-primary" disabled={!other || busy} onClick={() => void go()}><Icon.check /> {busy ? 'Ligando…' : 'Ligar os dois cadastros'}</button>
    </>}>
      {!other ? (<>
        <p className="muted small">Escolha qual cadastro é a <b>mesma pessoa</b> que <b>{person.name}</b> ({ROLE_LABEL[person.role].toLowerCase()}).</p>
        {similar.length > 0 && (<>
          <div className="mg-title">Nomes parecidos</div>
          <div className="mg-list">{similar.map(({ p, s }) => (
            <button type="button" key={p.id} className="mg-item" onClick={() => pick(p)}>
              <span className="avatar">{initials(p.name)}</span>
              <span className="mg-info"><b>{p.name}</b><small>{p.shiftName} · {usage[p.id] ?? 0} escala(s){p.active ? '' : ' · inativo'}</small></span>
              <span className={`mg-score s${Math.round(s * 100)}`}>{level(s)}</span>
            </button>
          ))}</div>
        </>)}
        <div className="mg-title">Ou procure no cadastro</div>
        <PersonPicker people={sameRole} value={null} onChange={pick} />
      </>) : (<>
        <p className="muted small">Qual nome <b>fica</b>? O outro vira apelido: quando aparecer numa escala importada (foto), o sistema já reconhece.</p>
        <div className="mg-pair">{card(person)}{card(other)}</div>
        <ul className="mg-what small">
          <li>Escalas da semana, do fim de semana e importadas de <b>{drop!.name}</b> passam para <b>{keep.name}</b>.</li>
          <li>Faltas, sobras e o acesso ao app da equipe também passam.</li>
          <li>O cadastro <b>{drop!.name}</b> é removido (o nome fica como apelido de {keep.name}).</li>
        </ul>
        <button type="button" className="link-btn" onClick={() => pick(null)}>Escolher outra pessoa</button>
      </>)}
      {err && <div className="alert alert-err">{err}</div>}
    </Modal>
  );
}

/** Lista de cadastros provavelmente repetidos; o usuário decide um por um. */
export function DuplicatesDialog({ people, onClose, onPick }: { people: Person[]; onClose: () => void; onPick: (a: Person, b: Person) => void }) {
  const pairs = useMemo(() => similarPairs(people, 0.7), [people]);
  return (
    <Modal title="Nomes parecidos" wide onClose={onClose} footer={<button className="btn" onClick={onClose}>Fechar</button>}>
      <p className="muted small">Cadastros da mesma função com nomes muito parecidos. Confira e, se forem a mesma pessoa, toque em <b>Ligar</b> e escolha qual nome fica. Se não forem, é só ignorar.</p>
      {pairs.length === 0 ? <p className="muted">Nenhum nome parecido encontrado.</p> : (
        <div className="mg-dupes">{pairs.slice(0, 80).map(({ a, b, score }) => (
          <div key={`${a.id}-${b.id}`} className="mg-dupe">
            <span className="mg-names"><b>{a.name}</b><span className="mg-eq">⇄</span><b>{b.name}</b></span>
            <span className="muted small">{ROLE_LABEL[a.role]}</span>
            <span className={`mg-score s${Math.round(score * 100)}`}>{level(score)}</span>
            <button className="btn btn-sm" onClick={() => onPick(a, b)}><Icon.link /> Ligar</button>
          </div>
        ))}</div>
      )}
    </Modal>
  );
}
