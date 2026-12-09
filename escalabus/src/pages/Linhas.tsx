import { useSearchParams } from 'react-router-dom';
import { useEffect, useMemo, useState } from 'react';
import { get, send } from '../api';
import { MoovitImport, MoovitLinesImport, PlanilhaImport, TimesEditor, type TimesByDay } from '../components/LineTimes';
import { useApp } from '../state';
import { Icon } from '../components/Icons';
import { IconAction, PageHeader } from '../components/PageHeader';
import { ActiveBadge, Empty, Field, Modal } from '../components/ui';
import type { Bus, Line } from '../../shared/types';

export function LinhasPage() {
  const { catalog, reloadCatalog, toast, online } = useApp();
  const [params] = useSearchParams();
  const [q, setQ] = useState(() => params.get('q') ?? '');
  useEffect(() => { const v = params.get('q'); if (v != null) setQ(v); }, [params]);
  const [edit, setEdit] = useState<Partial<Line> | null>(null);
  const [times, setTimes] = useState<Record<number, TimesByDay & { source: string }>>({});
  const [moovit, setMoovit] = useState<string | null>(null);
  const [bulk, setBulk] = useState(false);
  const [plan, setPlan] = useState(false);
  const [editTimes, setEditTimes] = useState<Line | null>(null);
  const loadTimes = () => get<Record<number, TimesByDay & { source: string }>>('/api/line-times').then(setTimes).catch(() => {});
  useEffect(() => { void loadTimes(); }, []);
  const list = useMemo(() => (catalog?.lines ?? []).filter((l) => {
    const t = q.trim().toLowerCase();
    return !t || l.code.toLowerCase().includes(t) || (l.description ?? '').toLowerCase().includes(t);
  }).sort((a, b) => a.code.localeCompare(b.code, 'pt-BR', { numeric: true })), [catalog, q]);
  if (!catalog) return <p>Carregando…</p>;

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast(ok); await reloadCatalog(); } catch (e) { toast((e as Error).message, 'err'); }
  };
  return (
    <div>
      <PageHeader title="Linhas de Ônibus" subtitle="Códigos, itinerários e horários das linhas (importáveis do Moovit)"
        right={<>
          <button className="btn" disabled={!online} onClick={() => setPlan(true)}>Importar planilha</button>
          <button className="btn" disabled={!online} onClick={() => setBulk(true)}>Lista de linhas do Moovit</button>
          <button className="btn" disabled={!online} onClick={() => setMoovit('')}>Horários do Moovit</button>
          <button className="btn btn-primary" disabled={!online} onClick={() => setEdit({ code: '', description: '', active: true })}><Icon.plus /> Nova Linha</button>
        </>} />
      <div className="panel">
      <div className="filters"><label className="search"><Icon.search /><input type="search" placeholder="Buscar código ou itinerário…" value={q} onChange={(e) => setQ(e.target.value)} /></label></div>
      {list.length === 0 ? <Empty>Nenhuma linha cadastrada.</Empty> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Linha</th><th>Descrição</th><th>Horários</th><th>Situação</th><th>Uso em escalas</th><th className="c">Ações</th></tr></thead>
          <tbody>{list.map((l) => {
            const used = catalog.usage.lines[l.id] ?? 0;
            return (
              <tr key={l.id} className={l.active ? '' : 'row-off'}>
                <td className="strong">{l.code}</td><td>{l.description}</td>
                <td className="nowrap">{times[l.id] ? <button className="link-btn" onClick={() => setEditTimes(l)}>
                  {times[l.id].util.length} úteis · {times[l.id].sabado.length} sáb · {times[l.id].domingo.length} dom{times[l.id].source === 'gtfs' ? ' (GTFS)' : times[l.id].source === 'moovit' ? ' (Moovit)' : times[l.id].source === 'planilha' ? ' (planilha)' : ''}</button>
                  : <button className="link-btn muted" disabled={!online} onClick={() => setEditTimes(l)}>adicionar</button>}</td>
                <td><ActiveBadge active={l.active} /></td><td>{used}</td>
                <td className="c"><span className="row-actions">
                  <IconAction title="Editar" disabled={!online} onClick={() => setEdit(l)}><Icon.edit /></IconAction>
                  <IconAction kind="neutral" title="Atualizar pelo Moovit" disabled={!online} onClick={() => setMoovit(l.code)}><Icon.upload /></IconAction>
                  <IconAction kind="neutral" title={l.active ? 'Inativar' : 'Reativar'} disabled={!online} onClick={() => void act(() => send('PUT', `/api/lines/${l.id}`, { ...l, active: !l.active }), 'Situação alterada.')}><Icon.power /></IconAction>
                  <IconAction kind="danger" title={used ? 'Já usada em escalas: inative em vez de excluir' : 'Excluir'} disabled={!online || used > 0} onClick={() => { if (confirm(`Excluir a linha ${l.code}?`)) void act(() => send('DELETE', `/api/lines/${l.id}`), 'Linha excluída.'); }}><Icon.trash /></IconAction>
                </span></td>
              </tr>
            );
          })}</tbody>
        </table></div>
      )}
      </div>
      {plan && <PlanilhaImport lines={catalog.lines} onClose={() => setPlan(false)} onDone={(r) => { setPlan(false); toast(`Planilha importada: ${r.created} linhas novas, ${r.updated} atualizadas.`); void reloadCatalog(); void loadTimes(); }} />}
      {bulk && <MoovitLinesImport lines={catalog.lines} onClose={() => setBulk(false)} onDone={(r) => { setBulk(false); toast(`${r.created} linhas cadastradas, ${r.updated} atualizadas.`); void reloadCatalog(); }} />}
      {moovit != null && <MoovitImport lines={catalog.lines} times={times} initialCode={moovit} onClose={() => setMoovit(null)} onDone={() => { setMoovit(null); toast('Linha importada do Moovit.'); void reloadCatalog(); void loadTimes(); }} />}
      {editTimes && <TimesEditor lineId={editTimes.id} code={editTimes.code} initial={times[editTimes.id]} onClose={() => setEditTimes(null)} onSaved={() => { setEditTimes(null); toast('Horários salvos.'); void loadTimes(); }} />}
      {edit && <LineForm initial={edit} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await reloadCatalog(); }} />}
    </div>
  );
}

export function OnibusPage() {
  const { catalog, reloadCatalog, toast, online } = useApp();
  const [params] = useSearchParams();
  const [q, setQ] = useState(() => params.get('q') ?? '');
  useEffect(() => { const v = params.get('q'); if (v != null) setQ(v); }, [params]);
  const [edit, setEdit] = useState<Partial<Bus> | null>(null);
  const list = useMemo(() => (catalog?.buses ?? []).filter((b) => {
    const t = q.trim().toLowerCase();
    return !t || b.fleetNumber.toLowerCase().includes(t) || b.plate.toLowerCase().includes(t);
  }).sort((a, b) => a.fleetNumber.localeCompare(b.fleetNumber, 'pt-BR', { numeric: true })), [catalog, q]);
  if (!catalog) return <p>Carregando…</p>;
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast(ok); await reloadCatalog(); } catch (e) { toast((e as Error).message, 'err'); }
  };
  return (
    <div>
      <PageHeader title="Cadastro de Ônibus" subtitle="Número de frota (carro) e placa"
        right={<button className="btn btn-primary" disabled={!online} onClick={() => setEdit({ fleetNumber: '', plate: '', active: true })}><Icon.plus /> Novo Ônibus</button>} />
      <div className="panel">
      <div className="filters"><label className="search"><Icon.search /><input type="search" placeholder="Buscar carro ou placa…" value={q} onChange={(e) => setQ(e.target.value)} /></label></div>
      {list.length === 0 ? <Empty>Nenhum ônibus cadastrado.</Empty> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Número</th><th>Placa</th><th>Situação</th><th>Uso em escalas</th><th className="c">Ações</th></tr></thead>
          <tbody>{list.map((b) => {
            const used = catalog.usage.buses[b.id] ?? 0;
            return (
              <tr key={b.id} className={b.active ? '' : 'row-off'}>
                <td className="strong">{b.fleetNumber}</td><td>{b.plate || <span className="muted">—</span>}</td><td><ActiveBadge active={b.active} /></td><td>{used}</td>
                <td className="c"><span className="row-actions">
                  <IconAction title="Editar" disabled={!online} onClick={() => setEdit(b)}><Icon.edit /></IconAction>
                  <IconAction kind="neutral" title={b.active ? 'Inativar' : 'Reativar'} disabled={!online} onClick={() => void act(() => send('PUT', `/api/buses/${b.id}`, { ...b, active: !b.active }), 'Situação alterada.')}><Icon.power /></IconAction>
                  <IconAction kind="danger" title={used ? 'Já usado em escalas: inative em vez de excluir' : 'Excluir'} disabled={!online || used > 0} onClick={() => { if (confirm(`Excluir o carro ${b.fleetNumber}?`)) void act(() => send('DELETE', `/api/buses/${b.id}`), 'Ônibus excluído.'); }}><Icon.trash /></IconAction>
                </span></td>
              </tr>
            );
          })}</tbody>
        </table></div>
      )}
      </div>
      {edit && <BusForm initial={edit} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await reloadCatalog(); }} />}
    </div>
  );
}

/** Formulário de linha (novo ou edição), em modal. */
export function LineForm({ initial, onClose, onSaved }: { initial: Partial<Line>; onClose: () => void; onSaved: () => void | Promise<void> }) {
  const { toast } = useApp();
  const [edit, setEdit] = useState<Partial<Line>>(initial);
  return (
    <SimpleForm title={edit.id ? 'Editar linha' : 'Nova linha'} onClose={onClose}
      onSave={async () => {
        const body = { code: edit.code ?? '', description: edit.description || null, active: edit.active ?? true };
        if (edit.id) await send('PUT', `/api/lines/${edit.id}`, body); else await send('POST', '/api/lines', body);
        toast('Linha salva.'); await onSaved();
      }}>
      <Field label="Código da linha" hint="Ex.: 0.783 ou 141.8"><input value={edit.code ?? ''} onChange={(e) => setEdit({ ...edit, code: e.target.value })} maxLength={30} /></Field>
      <Field label="Descrição / itinerário (opcional)"><input value={edit.description ?? ''} onChange={(e) => setEdit({ ...edit, description: e.target.value })} maxLength={200} /></Field>
      <label className="check"><input type="checkbox" checked={edit.active ?? true} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Ativa</label>
    </SimpleForm>
  );
}

/** Formulário de ônibus (novo ou edição), em modal. */
export function BusForm({ initial, onClose, onSaved }: { initial: Partial<Bus>; onClose: () => void; onSaved: () => void | Promise<void> }) {
  const { toast } = useApp();
  const [edit, setEdit] = useState<Partial<Bus>>(initial);
  return (
    <SimpleForm title={edit.id ? 'Editar ônibus' : 'Novo ônibus'} onClose={onClose}
      onSave={async () => {
        const body = { fleetNumber: edit.fleetNumber ?? '', plate: (edit.plate ?? '').toUpperCase(), active: edit.active ?? true };
        if (edit.id) await send('PUT', `/api/buses/${edit.id}`, body); else await send('POST', '/api/buses', body);
        toast('Ônibus salvo.'); await onSaved();
      }}>
      <Field label="Número de frota (carro)"><input value={edit.fleetNumber ?? ''} onChange={(e) => setEdit({ ...edit, fleetNumber: e.target.value })} maxLength={20} /></Field>
      <Field label="Placa (opcional)" hint="Ex.: ABC1D23 ou ABC-1234"><input value={edit.plate ?? ''} onChange={(e) => setEdit({ ...edit, plate: e.target.value.toUpperCase() })} maxLength={8} /></Field>
      <label className="check"><input type="checkbox" checked={edit.active ?? true} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Ativo</label>
    </SimpleForm>
  );
}

export function SimpleForm({ title, onClose, onSave, children }: { title: string; onClose: () => void; onSave: () => Promise<void>; children: React.ReactNode }) {
  const { online } = useApp();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Cancelar</button>
      <button className="btn btn-primary" disabled={busy || !online} onClick={async () => {
        setBusy(true); setErr(null);
        try { await onSave(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
      }}>Salvar</button>
    </>}>
      <div className="form-grid">{children}</div>
      {err && <div className="alert alert-err">{err}</div>}
    </Modal>
  );
}
