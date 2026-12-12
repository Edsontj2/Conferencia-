import { useSearchParams } from 'react-router-dom';
import { useEffect, useMemo, useState } from 'react';
import { ApiError, send } from '../api';
import { useApp } from '../state';
import { Icon } from '../components/Icons';
import { IconAction, PageHeader } from '../components/PageHeader';
import { ActiveBadge, Empty, Field, Modal } from '../components/ui';
import { DuplicatesDialog, MergeDialog } from '../components/PeopleMerge';
import type { Person } from '../../shared/types';
import { ROLE_LABEL } from '../../shared/types';
import { formatPhone, phoneProblem } from '../../shared/whatsapp';
import { crossesMidnight } from '../../shared/time';

export type PersonFormData = Omit<Person, 'id'> & { id?: number };
type Form = PersonFormData;
/** Selo de férias: "De férias até dd/mm" (em curso) ou "Férias dd/mm–dd/mm" (marcadas para depois); some quando já passou. */
function feriasBadge(p: { feriasDe?: string | null; feriasAte?: string | null }) {
  if (!p.feriasDe || !p.feriasAte) return null;
  const today = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  if (p.feriasAte < today) return null;
  const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  const now = p.feriasDe <= today;
  return <span className={`badge ${now ? 'badge-ferias' : 'badge-ferias-prox'}`}>{now ? `De férias até ${dm(p.feriasAte)}` : `Férias ${dm(p.feriasDe)}–${dm(p.feriasAte)}`}</span>;
}

export const blankPerson: Form = { name: '', role: 'motorista', shiftName: '', availStart: '05:00', availEnd: '13:00', whatsapp: '', active: true, cargo: '', daysOff: [], quinzena: false, quinzenaUntil: null, prefAmServiceId: null, prefPmServiceId: null, folguista: false, feriasDe: null, feriasAte: null };
const DOW = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const daysOffText = (d?: number[]) => (d?.length ? [...d].sort().map((x) => DOW[x]).join(', ') : '—');

export function PessoasPage() {
  const { catalog, reloadCatalog, toast, online } = useApp();
  const [params] = useSearchParams();
  const [q, setQ] = useState(() => params.get('q') ?? '');
  useEffect(() => { const v = params.get('q'); if (v != null) setQ(v); }, [params]);
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('ativos');
  const [edit, setEdit] = useState<Form | null>(null);
  const [merge, setMerge] = useState<{ person: Person; other?: Person } | null>(null);
  const [dupes, setDupes] = useState(false);

  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (catalog?.people ?? []).filter((p) =>
      (!t || p.name.toLowerCase().includes(t) || p.shiftName.toLowerCase().includes(t) || (p.whatsapp ?? '').includes(t.replace(/\D/g, '') || '§')) &&
      (!role || p.role === role) && (status === 'todos' || (status === 'ativos') === p.active));
  }, [catalog, q, role, status]);

  if (!catalog) return <p>Carregando…</p>;

  const toggle = async (p: Person) => {
    try {
      await send('PUT', `/api/people/${p.id}`, { ...p, active: !p.active });
      toast(p.active ? 'Pessoa inativada.' : 'Pessoa reativada.');
      await reloadCatalog();
    } catch (e) { toast((e as Error).message, 'err'); }
  };
  const remove = async (p: Person) => {
    if (!confirm(`Excluir definitivamente ${p.name}? Só é possível porque nunca participou de escalas.`)) return;
    try { await send('DELETE', `/api/people/${p.id}`); toast('Pessoa excluída.'); await reloadCatalog(); } catch (e) { toast((e as Error).message, 'err'); }
  };

  return (
    <div>
      <PageHeader title="Cadastro de Pessoas" subtitle="Motoristas e cobradores, turnos e contatos"
        right={<>
          <button className="btn" disabled={!online} onClick={() => setDupes(true)}><Icon.link /> Nomes parecidos</button>
          <button className="btn btn-primary" disabled={!online} onClick={() => setEdit({ ...blankPerson, role: role === 'cobrador' ? 'cobrador' : 'motorista' })}><Icon.plus /> Nova Pessoa</button>
        </>} />
      <div className="panel">
      <div className="u-tabs">
        {[['', 'Todos'], ['motorista', 'Motoristas'], ['cobrador', 'Cobradores']].map(([v, l]) => (
          <button key={v} className={role === v ? 'active' : ''} onClick={() => setRole(v)}>{l}
            <span className="count">{(catalog.people ?? []).filter((p) => (!v || p.role === v) && (status === 'todos' || (status === 'ativos') === p.active)).length}</span></button>
        ))}
      </div>
      <div className="filters">
        <label className="search"><Icon.search /><input type="search" placeholder="Buscar por nome, turno ou telefone…" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Situação">
          <option value="ativos">Ativos</option><option value="inativos">Inativos</option><option value="todos">Todos</option>
        </select>
        <span className="muted">{list.length} registro(s)</span>
      </div>
      {list.length === 0 ? <Empty>Nenhuma pessoa encontrada.</Empty> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Nome</th><th>Função</th><th>Turno</th><th>Disponível</th><th>Folgas</th><th>Quinzena</th><th>Telefone</th><th>Situação</th><th>Escalas</th><th className="c">Ações</th></tr></thead>
            <tbody>
              {list.map((p) => {
                const used = catalog.usage.people[p.id] ?? 0;
                return (
                  <tr key={p.id} className={p.active ? '' : 'row-off'}>
                    <td>{p.name}{p.cargo ? <div className="muted small">{p.cargo}</div> : null}</td>
                    <td><span className={`role-badge ${p.role}`}>{ROLE_LABEL[p.role]}</span>{p.folguista && <span className="badge badge-folga" title="Cobre as vagas que sobram">Folguista</span>}{feriasBadge(p)}</td>
                    <td>{p.shiftName}</td>
                    <td className="nowrap">{p.availStart === p.availEnd ? '24 horas' : `${p.availStart}–${p.availEnd}${crossesMidnight(p.availStart, p.availEnd) ? ' (+1)' : ''}`}</td>
                    <td className="nowrap">{daysOffText(p.daysOff)}</td>
                    <td>{p.quinzena ? <span className="badge badge-ok" title={p.quinzenaUntil ? `até ${p.quinzenaUntil.split('-').reverse().join('/')}` : ''}>Sim</span> : <span className="muted">—</span>}</td>
                    <td className="nowrap">{formatPhone(p.whatsapp)}</td>
                    <td><ActiveBadge active={p.active} /></td>
                    <td>{used}</td>
                    <td className="c"><span className="row-actions">
                      <IconAction title="Editar" disabled={!online} onClick={() => setEdit({ ...p, whatsapp: p.whatsapp ?? '' })}><Icon.edit /></IconAction>
                      <IconAction kind="neutral" title="Ligar a outro cadastro da mesma pessoa" disabled={!online} onClick={() => setMerge({ person: p })}><Icon.link /></IconAction>
                      <IconAction kind="neutral" title={p.active ? 'Inativar' : 'Reativar'} disabled={!online} onClick={() => void toggle(p)}><Icon.power /></IconAction>
                      <IconAction kind="danger" title={used ? 'Já usada em escalas: inative em vez de excluir' : 'Excluir'} disabled={!online || used > 0} onClick={() => void remove(p)}><Icon.trash /></IconAction>
                    </span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small panel-note">Pessoas que já participaram de escalas não podem ser excluídas — inative-as. O histórico guarda o nome usado em cada escala.</p>
      </div>
      {edit && <PersonForm initial={edit} used={edit.id ? (catalog.usage.people[edit.id] ?? 0) > 0 : false} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await reloadCatalog(); }} />}
      {dupes && <DuplicatesDialog people={catalog.people} onClose={() => setDupes(false)} onPick={(a, b) => { setDupes(false); setMerge({ person: a, other: b }); }} />}
      {merge && <MergeDialog person={merge.person} initialOther={merge.other} people={catalog.people} usage={catalog.usage.people} onClose={() => setMerge(null)}
        onDone={(r) => { setMerge(null); toast(`${r.dropped} ligado a ${r.keep.name}: ${r.schedules} serviço(s) de escala, ${r.imported} de escalas importadas e ${r.occurrences} falta(s)/sobra(s) passaram para ${r.keep.name}.`); void reloadCatalog(); }} />}
    </div>
  );
}

export function PersonForm({ initial, used, onClose, onSaved }: { initial: Form; used: boolean; onClose: () => void; onSaved: () => void }) {
  const { toast, online, catalog } = useApp();
  const [f, setF] = useState<Form>(initial);
  const shifts = catalog?.settings.shifts ?? [];
  const lines = new Map((catalog?.lines ?? []).map((l) => [l.id, l.code]));
  const weekServices = (catalog?.services ?? []).filter((s) => s.active && s.weekday !== 0 && s.weekday !== 6)
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
  // manhã x tarde: pelo turno do serviço; sem turno reconhecível, pelo horário de saída (antes do meio-dia = manhã)
  const isMorning = (s: (typeof weekServices)[number]) => {
    const n = s.shiftName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (n.includes('manh') || n.includes('madrug')) return true;
    if (n.includes('tard') || n.includes('noit')) return false;
    return s.startTime < '12:00';
  };
  const amServices = weekServices.filter((s) => isMorning(s) || s.id === initial.prefAmServiceId);
  const pmServices = weekServices.filter((s) => !isMorning(s) || s.id === initial.prefPmServiceId);
  const svcLabel = (s: (typeof weekServices)[number]) => `${s.startTime}–${s.endTime} · linha ${lines.get(s.lineId) ?? '?'}${s.code ? ` · nº ${s.code}` : ''}`;
  const pickShift = (name: string) => {
    const sh = shifts.find((x) => x.name === name);
    setF((x) => ({ ...x, shiftName: name, ...(sh ? { availStart: sh.start, availEnd: sh.end } : {}) }));
  };
  const toggleDay = (d: number) => setF((x) => ({ ...x, daysOff: (x.daysOff ?? []).includes(d) ? (x.daysOff ?? []).filter((y) => y !== d) : [...(x.daysOff ?? []), d].sort() }));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const phoneErr = f.whatsapp ? phoneProblem(f.whatsapp) : null;

  const save = async () => {
    setErr(null);
    if (f.name.trim().length < 3) { setErr('Informe o nome completo.'); return; }
    if (!f.shiftName.trim()) { setErr('Informe o nome do turno.'); return; }
    if (phoneErr) { setErr(phoneErr); return; }
    setBusy(true);
    try {
      const body = {
        name: f.name, role: f.role, shiftName: f.shiftName, availStart: f.availStart, availEnd: f.availEnd, whatsapp: f.whatsapp || null, active: f.active,
        cargo: f.cargo ?? '', daysOff: f.daysOff ?? [], quinzena: !!f.quinzena, quinzenaUntil: f.quinzena ? f.quinzenaUntil || null : null, folguista: !!f.folguista, feriasDe: f.feriasDe || null, feriasAte: f.feriasAte || null,
        prefAmServiceId: f.quinzena ? f.prefAmServiceId ?? null : null, prefPmServiceId: f.quinzena ? f.prefPmServiceId ?? null : null,
      };
      if (f.id) await send('PUT', `/api/people/${f.id}`, body); else await send('POST', '/api/people', body);
      toast('Pessoa salva.');
      onSaved();
    } catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); } finally { setBusy(false); }
  };

  return (
    <Modal title={f.id ? 'Editar pessoa' : 'Nova pessoa'} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn btn-primary" disabled={busy || !online} onClick={() => void save()}>Salvar</button></>}>
      <div className="form-grid">
        <Field label="Nome completo"><input value={f.name} onChange={(e) => set('name', e.target.value)} maxLength={120} autoComplete="off" /></Field>
        <Field label="Função" hint={used ? 'Já usada em escalas: não pode mudar.' : undefined}>
          <select value={f.role} disabled={used} onChange={(e) => set('role', e.target.value as Form['role'])}>
            <option value="motorista">Motorista</option><option value="cobrador">Cobrador</option>
          </select>
        </Field>
        <Field label="Cargo (opcional)" hint="Ex.: Motorista, Cobrador, Folguista"><input value={f.cargo ?? ''} onChange={(e) => set('cargo', e.target.value)} maxLength={60} /></Field>
        <Field label="Turno" hint="Os turnos e horários são definidos em Configurações.">
          <select value={shifts.some((x) => x.name === f.shiftName) ? f.shiftName : f.shiftName ? '__outro' : ''} onChange={(e) => e.target.value === '__outro' ? set('shiftName', f.shiftName || 'Outro') : pickShift(e.target.value)}>
            <option value="">Escolha…</option>
            {shifts.map((x) => <option key={x.name} value={x.name}>{x.name} ({x.start}–{x.end})</option>)}
            <option value="__outro">Outro (digitar)</option>
          </select>
        </Field>
        {f.shiftName && !shifts.some((x) => x.name === f.shiftName) && (
          <Field label="Nome do turno"><input value={f.shiftName} onChange={(e) => set('shiftName', e.target.value)} maxLength={60} /></Field>
        )}
        <div className="field-row">
          <Field label="Horário inicial"><input type="time" value={f.availStart} onChange={(e) => set('availStart', e.target.value)} /></Field>
          <Field label="Horário final"><input type="time" value={f.availEnd} onChange={(e) => set('availEnd', e.target.value)} /></Field>
        </div>
        <p className="field-hint">
          O serviço inteiro precisa caber neste horário. Final menor que o inicial = atravessa a meia-noite (ex.: 18:00–01:00). Inicial igual ao final = disponível 24 horas.
        </p>
        <Field label="Folgas fixas" hint="Dias em que a pessoa nunca é escalada (no 5x2, normalmente dois dias).">
          <div className="dow-pick">{DOW.map((d, i) => (
            <button type="button" key={d} className={(f.daysOff ?? []).includes(i) ? 'on' : ''} onClick={() => toggleDay(i)}>{d}</button>
          ))}</div>
        </Field>
        <Field label="Férias (opcional)" hint="Nesse período a pessoa não entra em nenhuma escala (semana, fim de semana, gerador e assistente).">
          <div className="field-row">
            <input type="date" aria-label="Férias de" value={f.feriasDe ?? ''} onChange={(e) => { set('feriasDe', e.target.value || null); if (e.target.value && (!f.feriasAte || f.feriasAte < e.target.value)) set('feriasAte', e.target.value); }} />
            <input type="date" aria-label="Férias até" value={f.feriasAte ?? ''} min={f.feriasDe ?? undefined} onChange={(e) => set('feriasAte', e.target.value || null)} />
          </div>
          {(f.feriasDe || f.feriasAte) && <button type="button" className="link-btn" onClick={() => { set('feriasDe', null); set('feriasAte', null); }}>Tirar férias</button>}
        </Field>
        <label className="check"><input type="checkbox" checked={!!f.folguista} onChange={(e) => { set('folguista', e.target.checked); if (e.target.checked) set('quinzena', false); }} /> <span><b>Folguista</b> — não tem serviço fixo: ao gerar a escala, cobre as vagas que sobram (folgas, faltas e sobras)</span></label>
        <label className="check"><input type="checkbox" checked={!!f.quinzena} onChange={(e) => { set('quinzena', e.target.checked); if (e.target.checked) set('folguista', false); }} /> <span><b>Quinzena</b> — trabalha de segunda a sexta em jornada dupla (manhã + tarde)</span></label>
        {f.quinzena && (
          <div className="quinzena-box">
            <Field label="Serviço preferencial da manhã">
              <select value={f.prefAmServiceId ?? ''} onChange={(e) => set('prefAmServiceId', e.target.value ? Number(e.target.value) : null)}>
                <option value="">— escolha —</option>{amServices.map((s) => <option key={s.id} value={s.id}>{svcLabel(s)}</option>)}
              </select>
            </Field>
            <Field label="Serviço preferencial da tarde">
              <select value={f.prefPmServiceId ?? ''} onChange={(e) => set('prefPmServiceId', e.target.value ? Number(e.target.value) : null)}>
                <option value="">— escolha —</option>{pmServices.map((s) => <option key={s.id} value={s.id}>{svcLabel(s)}</option>)}
              </select>
            </Field>
            <Field label="Quinzena até (opcional)" hint="Depois desta data a pessoa volta ao normal.">
              <input type="date" value={f.quinzenaUntil ?? ''} onChange={(e) => set('quinzenaUntil', e.target.value || null)} />
            </Field>
            {!weekServices.length && <p className="muted small">Cadastre os serviços dos dias úteis em Serviços para escolher os preferenciais.</p>}
          </div>
        )}
        <Field label="WhatsApp (opcional)" error={phoneErr} hint="Com código do país e DDD. Ex.: +55 11 98765-4321">
          <input type="tel" inputMode="tel" value={f.whatsapp ?? ''} onChange={(e) => set('whatsapp', e.target.value)} placeholder="+55 11 98765-4321" />
        </Field>
        <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} /> Ativo(a)</label>
      </div>
      {err && <div className="alert alert-err">{err}</div>}
    </Modal>
  );
}
