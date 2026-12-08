import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../state';
import { get, send } from '../api';
import { PageHeader, IconAction } from '../components/PageHeader';
import { Empty, Field, Modal } from '../components/ui';
import { Icon } from '../components/Icons';
import { addDays, dayLabel, fmtDate, todayLocal } from '../../shared/time';
import { mondayOf } from '../../shared/week';
import { OCC_LABEL } from '../../shared/occurrences';
import type { Occurrence, OccurrenceKind } from '../../shared/types';

const dia = (d: string) => `${dayLabel(d).slice(0, 3).toLowerCase()} ${fmtDate(d)}`;

/**
 * Faltas e sobras: regras pontuais por pessoa que o gerador respeita na semana e no fim de semana.
 *  - Ausência: não trabalha nos dias (falta, atestado, férias).
 *  - Sobra: não trabalha num dia e dobra (dois serviços) em outro — ex.: dobra no sábado para folgar no domingo.
 */
export function OcorrenciasPage() {
  const { online, toast } = useApp();
  const monday = mondayOf(todayLocal());
  const [from, setFrom] = useState(addDays(monday, -7));
  const [to, setTo] = useState(addDays(monday, 27));
  const [list, setList] = useState<Occurrence[] | null>(null);
  const [form, setForm] = useState<OccurrenceKind | null>(null);

  const load = useCallback(async () => {
    try { setList(await get<Occurrence[]>(`/api/occurrences?from=${from}&to=${to}`)); } catch (e) { toast((e as Error).message, 'err'); }
  }, [from, to, toast]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const f = () => void load(); window.addEventListener('escalabus:changed', f); return () => window.removeEventListener('escalabus:changed', f); }, [load]);

  const remove = async (o: Occurrence) => {
    if (!confirm(`Excluir ${OCC_LABEL[o.kind].toLowerCase()} de ${o.personName}?`)) return;
    try { await send('DELETE', `/api/occurrences/${o.id}`); await load(); } catch (e) { toast((e as Error).message, 'err'); }
  };

  return (
    <div>
      <PageHeader title="Faltas e sobras" subtitle="Regras pontuais que o gerador respeita na escala da semana e na do fim de semana"
        right={<>
          <button className="btn" disabled={!online} onClick={() => setForm('ausencia')}><Icon.plus /> Ausência</button>
          <button className="btn btn-primary" disabled={!online} onClick={() => setForm('sobra')}><Icon.plus /> Sobra</button>
        </>} />

      <section className="card">
        <div className="filters">
          <Field label="De"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Até"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
        {!list ? <p className="muted">Carregando…</p> : list.length === 0 ? <Empty>Nenhuma falta ou sobra no período.</Empty> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Pessoa</th><th>Tipo</th><th>Não trabalha</th><th>Dobra</th><th>Obs.</th><th /></tr></thead>
            <tbody>
              {list.map((o) => (
                <tr key={o.id}>
                  <td><b>{o.personName}</b></td>
                  <td>{OCC_LABEL[o.kind]}</td>
                  <td>{o.dateFrom === o.dateTo ? dia(o.dateFrom) : `${dia(o.dateFrom)} a ${dia(o.dateTo)}`}</td>
                  <td>{o.doubleDate ? dia(o.doubleDate) : '—'}</td>
                  <td className="muted small">{o.note}</td>
                  <td><IconAction kind="danger" title="Excluir" onClick={() => void remove(o)} disabled={!online}><Icon.trash /></IconAction></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
      {form && <OccurrenceForm initialKind={form} onClose={() => setForm(null)} onSaved={async () => { setForm(null); await load(); }} />}
    </div>
  );
}

/** Registro de falta (ausência) ou sobra, em modal. */
export function OccurrenceForm({ initialKind, onClose, onSaved }: { initialKind: OccurrenceKind; onClose: () => void; onSaved: () => void | Promise<void> }) {
  const { catalog, online, toast } = useApp();
  const monday = mondayOf(todayLocal());
  const [kind, setKind] = useState<OccurrenceKind>(initialKind);
  const [name, setName] = useState('');
  const [d1, setD1] = useState(addDays(monday, 6));
  const [d2, setD2] = useState(addDays(monday, 6));
  const [dbl, setDbl] = useState(addDays(monday, 5));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const people = useMemo(() => (catalog?.people ?? []).filter((p) => p.active), [catalog]);
  const person = people.find((p) => p.name === name.trim().toUpperCase());

  const add = async () => {
    if (!person) { setErr('Escolha a pessoa da lista.'); return; }
    setBusy(true); setErr(null);
    try {
      await send('POST', '/api/occurrences', kind === 'sobra'
        ? { personId: person.id, kind, dateFrom: d1, doubleDate: dbl, note }
        : { personId: person.id, kind, dateFrom: d1, dateTo: d2 < d1 ? d1 : d2, note });
      toast(kind === 'sobra' ? `Sobra registrada: ${person.name} folga ${dia(d1)} e dobra ${dia(dbl)}.` : `Ausência registrada para ${person.name}.`);
      await onSaved();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Modal title={kind === 'sobra' ? 'Nova sobra' : 'Nova ausência'} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={!online || busy || !person} onClick={() => void add()}>Registrar</button></>}>
      <div className="tabs" role="tablist">
        <button className={kind === 'sobra' ? 'active' : ''} onClick={() => setKind('sobra')}>Sobra</button>
        <button className={kind === 'ausencia' ? 'active' : ''} onClick={() => setKind('ausencia')}>Ausência</button>
      </div>
      <p className="muted small">
        {kind === 'sobra'
          ? 'A pessoa não trabalha num dia e compensa dobrando (dois serviços) em outro. Ex.: ia trabalhar no domingo, dobra no sábado e folga no domingo.'
          : 'A pessoa não é escalada nesses dias. O gerador coloca outra pessoa na vaga e mantém o resto da escala igual à anterior.'}
      </p>
      <div className="form-grid">
        <Field label="Pessoa">
          <input list="occ-people" value={name} onChange={(e) => setName(e.target.value)} placeholder="Digite o nome" />
          <datalist id="occ-people">{people.map((p) => <option key={p.id} value={p.name}>{p.role}</option>)}</datalist>
        </Field>
        {kind === 'sobra' ? (<>
          <Field label="Dia que NÃO trabalha (folga)" hint={dia(d1)}><input type="date" value={d1} onChange={(e) => setD1(e.target.value)} /></Field>
          <Field label="Dia que DOBRA (dois serviços)" hint={dia(dbl)}><input type="date" value={dbl} onChange={(e) => setDbl(e.target.value)} /></Field>
        </>) : (<>
          <Field label="De" hint={dia(d1)}><input type="date" value={d1} onChange={(e) => setD1(e.target.value)} /></Field>
          <Field label="Até" hint={dia(d2 < d1 ? d1 : d2)}><input type="date" value={d2} min={d1} onChange={(e) => setD2(e.target.value)} /></Field>
        </>)}
        <Field label="Observação (opcional)"><input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
      {err && <div className="alert alert-err">{err}</div>}
    </Modal>
  );
}
