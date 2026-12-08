import { useMemo, useState } from 'react';
import { send } from '../api';
import { useApp } from '../state';
import { Icon } from '../components/Icons';
import { IconAction, PageHeader } from '../components/PageHeader';
import { ActiveBadge, Empty, Field } from '../components/ui';
import { SimpleForm } from './Linhas';
import { SERVICE_DAY_LABEL, type Service } from '../../shared/types';
import { serviceBusConflicts } from '../../shared/rules';
import { crossesMidnight } from '../../shared/time';

export type ServiceFormData = Omit<Service, 'id' | 'lineId' | 'busId'> & { id?: number; lineId: number | ''; busId: number | '' | null };
type Form = ServiceFormData;
export const blankService: Form = { weekday: 8, code: '', lineId: '', busId: null, startTime: '05:00', endTime: '11:00', shiftName: '', active: true };
const payload = (s: Form | Service) => ({ weekday: s.weekday, code: s.code ?? '', lineId: Number(s.lineId), busId: s.busId === '' || s.busId == null ? null : Number(s.busId), startTime: s.startTime, endTime: s.endTime, shiftName: s.shiftName, active: s.active });

export function ServicosPage() {
  const { catalog, reloadCatalog, toast, online } = useApp();
  const [day, setDay] = useState<string>('util');
  const [lineF, setLineF] = useState('');
  const [status, setStatus] = useState('ativos');
  const [edit, setEdit] = useState<Form | null>(null);

  const lines = useMemo(() => new Map((catalog?.lines ?? []).map((l) => [l.id, l])), [catalog]);
  const buses = useMemo(() => new Map((catalog?.buses ?? []).map((b) => [b.id, b])), [catalog]);
  const list = useMemo(() => (catalog?.services ?? []).filter((s) =>
    (!day || (day === 'util' ? s.weekday !== 0 && s.weekday !== 6 : day === 'fds' ? s.weekday === 0 || s.weekday === 6 : String(s.weekday) === day)) && (!lineF || String(s.lineId) === lineF) && (status === 'todos' || (status === 'ativos') === s.active),
  ), [catalog, day, lineF, status]);
  if (!catalog) return <p>Carregando…</p>;


  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast(ok); await reloadCatalog(); } catch (e) { toast((e as Error).message, 'err'); }
  };
  const weekCount = catalog.services.filter((s) => s.weekday !== 0 && s.weekday !== 6).length;
  const copySaturday = () => {
    if (!confirm('Copiar os serviços ativos de SÁBADO como serviços de DIAS ÚTEIS (segunda a sexta)? Depois ajuste o que for diferente.')) return;
    void act(() => send('POST', '/api/services/copy', { from: 6, to: 8 }), 'Serviços copiados para os dias úteis.');
  };

  return (
    <div>
      <PageHeader title="Serviços" subtitle="Cada serviço é uma vaga (motorista + cobrador) e serve de modelo para as escalas da semana e do fim de semana"
        right={<>
          {weekCount === 0 && <button className="btn" disabled={!online} onClick={copySaturday}>Copiar sábado → dias úteis</button>}
          <button className="btn btn-primary" disabled={!online} onClick={() => setEdit(blankService)}><Icon.plus /> Novo Serviço</button>
        </>} />
      <div className="filters">
        <select value={day} onChange={(e) => setDay(e.target.value)} aria-label="Dia">
          <option value="util">Dias úteis (semana)</option><option value="fds">Fim de semana</option><option value="">Todos</option>
          {[8, 1, 2, 3, 4, 5, 6, 0].map((d) => <option key={d} value={String(d)}>{SERVICE_DAY_LABEL[d]}</option>)}
        </select>
        <select value={lineF} onChange={(e) => setLineF(e.target.value)} aria-label="Linha"><option value="">Todas as linhas</option>{catalog.lines.map((l) => <option key={l.id} value={l.id}>{l.code}</option>)}</select>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Situação"><option value="ativos">Ativos</option><option value="inativos">Inativos</option><option value="todos">Todos</option></select>
        <span className="muted">{list.length} serviço(s)</span>
      </div>
      {list.length === 0 ? <Empty>Nenhum serviço. Cadastre linhas e ônibus e depois os serviços de sábado e domingo.</Empty> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Dia</th><th>Nº</th><th>Turno</th><th>Saída</th><th>Rendição</th><th>Linha</th><th>Carro</th><th>Situação</th><th className="c">Ações</th></tr></thead>
          <tbody>{list.map((s) => {
            const l = lines.get(s.lineId), b = s.busId == null ? undefined : buses.get(s.busId);
            return (
              <tr key={s.id} className={s.active ? '' : 'row-off'}>
                <td>{SERVICE_DAY_LABEL[s.weekday]}</td><td>{s.code || ''}</td><td>{s.shiftName}</td><td>{s.startTime}</td>
                <td className="nowrap">{s.endTime}{crossesMidnight(s.startTime, s.endTime) ? ' (+1)' : ''}</td>
                <td>{l?.code}{l && !l.active ? ' (inativa)' : ''}</td>
                <td>{b ? b.fleetNumber : <span className="muted">a definir</span>}{b && !b.active ? ' (inativo)' : ''}</td>
                <td><ActiveBadge active={s.active} /></td>
                <td className="c"><span className="row-actions">
                  <IconAction title="Editar" disabled={!online} onClick={() => setEdit({ ...s })}><Icon.edit /></IconAction>
                  <IconAction kind="neutral" title="Duplicar" disabled={!online} onClick={() => setEdit({ ...s, id: undefined })}><Icon.plus /></IconAction>
                  <IconAction kind="neutral" title={s.active ? 'Inativar' : 'Reativar'} disabled={!online} onClick={() => void act(() => send('PUT', `/api/services/${s.id}`, payload({ ...s, active: !s.active })), 'Situação alterada.')}><Icon.power /></IconAction>
                  <IconAction kind="danger" title="Excluir" disabled={!online} onClick={() => { if (confirm('Excluir este serviço-modelo? Escalas já geradas não são afetadas.')) void act(() => send('DELETE', `/api/services/${s.id}`), 'Serviço excluído.'); }}><Icon.trash /></IconAction>
                </span></td>
              </tr>
            );
          })}</tbody>
        </table></div>
      )}
      {edit && <ServiceForm initial={edit} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await reloadCatalog(); }} />}
    </div>
  );
}

/** Formulário de serviço-modelo (novo ou edição), em modal. */
export function ServiceForm({ initial, onClose, onSaved }: { initial: Form; onClose: () => void; onSaved: () => void | Promise<void> }) {
  const { catalog, toast } = useApp();
  const [edit, setEdit] = useState<Form>(initial);
  if (!catalog) return null;
  const conflictWith = (f: Form) => {
    if (f.lineId === '' || f.busId === '' || f.busId == null || !f.active) return null;
    const cand = { ...f, id: f.id ?? -1, lineId: f.lineId, busId: f.busId };
    const others = catalog.services.filter((s) => s.id !== f.id);
    const c = serviceBusConflicts([...others, cand]).find(([a, b]) => a.id === cand.id || b.id === cand.id);
    if (!c) return null;
    const o = c[0].id === cand.id ? c[1] : c[0];
    return `Este carro já está em outro serviço ativo com horário sobreposto: ${SERVICE_DAY_LABEL[o.weekday]} ${o.startTime}–${o.endTime}.`;
  };
  return (
    <SimpleForm title={edit.id ? 'Editar serviço' : 'Novo serviço'} onClose={onClose} onSave={async () => {
      if (edit.lineId === '') throw new Error('Escolha a linha.');
      if (!edit.shiftName.trim()) throw new Error('Informe o turno.');
      if (edit.startTime === edit.endTime) throw new Error('Saída e término não podem ser iguais.');
      const c = conflictWith(edit);
      if (c) throw new Error(c);
      if (edit.id) await send('PUT', `/api/services/${edit.id}`, payload(edit)); else await send('POST', '/api/services', payload(edit));
      toast('Serviço salvo.'); await onSaved();
    }}>
      <Field label="Dia da semana"><select value={edit.weekday} onChange={(e) => setEdit({ ...edit, weekday: Number(e.target.value) as Service['weekday'] })}>
        {[8, 1, 2, 3, 4, 5, 6, 0].map((d) => <option key={d} value={d}>{SERVICE_DAY_LABEL[d]}</option>)}
      </select></Field>
      <Field label="Número do serviço (opcional)" hint="Número/tabela usado na folha (SEQ)."><input value={edit.code ?? ''} onChange={(e) => setEdit({ ...edit, code: e.target.value })} maxLength={20} /></Field>
      <Field label="Linha"><select value={edit.lineId} onChange={(e) => setEdit({ ...edit, lineId: e.target.value ? Number(e.target.value) : '' })}>
        <option value="">Selecione…</option>
        {catalog.lines.filter((l) => l.active || l.id === edit.lineId).map((l) => <option key={l.id} value={l.id}>{l.code}{l.description ? ` – ${l.description}` : ''}</option>)}
      </select></Field>
      <Field label="Ônibus (carro)" hint="Pode ficar a definir; aparece como aviso na escala."><select value={edit.busId ?? ''} onChange={(e) => setEdit({ ...edit, busId: e.target.value ? Number(e.target.value) : null })}>
        <option value="">— a definir —</option>
        {catalog.buses.filter((b) => b.active || b.id === edit.busId).map((b) => <option key={b.id} value={b.id}>{b.fleetNumber}{b.plate ? ` – ${b.plate}` : ''}</option>)}
      </select></Field>
      <div className="field-row">
        <Field label="Saída"><input type="time" value={edit.startTime} onChange={(e) => setEdit({ ...edit, startTime: e.target.value })} /></Field>
        <Field label="Término / rendição" hint={crossesMidnight(edit.startTime, edit.endTime) ? 'Termina no dia seguinte' : undefined}><input type="time" value={edit.endTime} onChange={(e) => setEdit({ ...edit, endTime: e.target.value })} /></Field>
      </div>
      <Field label="Turno"><input value={edit.shiftName} onChange={(e) => setEdit({ ...edit, shiftName: e.target.value })} list="shift-names" placeholder="Ex.: Manhã" maxLength={60} /></Field>
      <datalist id="shift-names">{[...new Set([...catalog.services.map((s) => s.shiftName), ...catalog.people.map((p) => p.shiftName)])].map((s) => <option key={s} value={s} />)}</datalist>
      <label className="check"><input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Ativo</label>
      {conflictWith(edit) && <div className="alert alert-err">{conflictWith(edit)}</div>}
    </SimpleForm>
  );
}
