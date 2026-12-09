import { useMemo, useState } from 'react';
import { ApiError, send } from '../api';
import { Modal } from './ui';
import { readGtfsIndex, readGtfsTimes, type DayType, type GtfsIndex } from '../lib/gtfs';
import { Field } from './ui';
import { moovitUrlCode, parseMoovitLineList, parseMoovitText, spreadTimes, type MoovitDay } from '../../shared/moovit';
import type { Line } from '../../shared/types';
import { parseTimesSheets, type PlanResult } from '../../shared/planilha';
import { readCsv, readXlsx } from '../lib/xlsx';

export type TimesByDay = Record<DayType, { time: string; direction: string }[]>;
const DAY_LABEL: Record<DayType, string> = { util: 'Dias úteis', sabado: 'Sábado', domingo: 'Domingo' };

/** Importa linhas e horários do GTFS (arquivo .zip baixado do portal de dados abertos do GDF). */
export function GtfsImport({ existingCodes, onClose, onDone }: { existingCodes: string[]; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [idx, setIdx] = useState<GtfsIndex | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const [progress, setProgress] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setFile(f); setErr(null); setIdx(null);
    try {
      setProgress('Lendo linhas do arquivo… 0%');
      const r = await readGtfsIndex(f, (p) => setProgress(`Lendo linhas do arquivo… ${Math.round(p * 100)}%`));
      if (!r.routes.length) throw new Error('O arquivo não tem routes.txt: confira se é o GTFS (.zip).');
      setIdx(r);
      const codes = new Set(existingCodes.map((c) => c.trim()));
      setSel(new Set(r.routes.filter((x) => codes.has(x.code.trim())).map((x) => x.id)));
    } catch (e) { setErr((e as Error).message); } finally { setProgress(null); }
  };
  const run = async () => {
    if (!file || !idx || !sel.size) return;
    setErr(null);
    try {
      setProgress('Lendo horários… 0%');
      const lines = await readGtfsTimes(file, idx, sel, (p) => setProgress(`Lendo horários… ${Math.round(p * 100)}%`));
      setProgress('Gravando…');
      const r = await send<{ created: number; updated: number }>('POST', '/api/lines/import', { lines });
      alert(`Importação concluída: ${r.created} linha(s) nova(s), ${r.updated} atualizada(s). Os horários ficam em "Horários" de cada linha e podem ser alterados.`);
      onDone();
    } catch (e) { setErr(e instanceof ApiError ? e.message : (e as Error).message); } finally { setProgress(null); }
  };
  const term = q.trim().toLowerCase();
  const shown = useMemo(() => (idx?.routes ?? []).filter((r) => !term || r.code.toLowerCase().includes(term) || r.name.toLowerCase().includes(term)), [idx, term]);

  return (
    <Modal title="Importar linhas e horários (GTFS do GDF)" wide onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Fechar</button>
      <button className="btn btn-primary" disabled={!idx || !sel.size || !!progress} onClick={() => void run()}>Importar {sel.size || ''} linha(s)</button>
    </>}>
      <ol className="gtfs-steps">
        <li>No computador, abra o portal de dados abertos do DF (<b>dados.df.gov.br</b>) e procure por <b>GTFS</b> (linhas e horários do transporte público — SEMOB). Baixe o arquivo <b>.zip</b>.</li>
        <li>Escolha o arquivo abaixo. Ele é lido aqui no navegador (pode ter centenas de MB); só as linhas escolhidas vão para o sistema.</li>
        <li>Marque as linhas da empresa (as que já existem no cadastro vêm marcadas) e toque em <b>Importar</b>. Depois dá para alterar tudo.</li>
      </ol>
      <input type="file" accept=".zip,application/zip" onChange={(e) => void pick(e.target.files?.[0])} />
      {progress && <p className="muted">{progress}</p>}
      {err && <div className="alert alert-err">{err}</div>}
      {idx && (
        <>
          <div className="filters" style={{ marginTop: '.6rem' }}>
            <input type="search" placeholder="Procurar linha (código ou nome)…" value={q} onChange={(e) => setQ(e.target.value)} />
            <span className="muted small">{idx.routes.length} linhas no arquivo · {sel.size} marcadas</span>
            {sel.size > 0 && <button className="btn btn-sm" onClick={() => setSel(new Set())}>Desmarcar todas</button>}
          </div>
          <div className="gtfs-list">
            {shown.slice(0, 400).map((r) => (
              <label key={r.id} className="check">
                <input type="checkbox" checked={sel.has(r.id)} onChange={(e) => setSel((s) => { const n = new Set(s); if (e.target.checked) n.add(r.id); else n.delete(r.id); return n; })} />
                <b>{r.code}</b> <span className="muted small">{r.name} · {r.trips} viagens</span>
              </label>
            ))}
            {shown.length > 400 && <p className="muted small">Mostrando 400 de {shown.length}. Use a busca.</p>}
          </div>
        </>
      )}
    </Modal>
  );
}

/** Edita os horários de partida de uma linha (um horário por linha do texto; opcionalmente "HH:MM sentido"). */
export function TimesEditor({ lineId, code, initial, onClose, onSaved }: { lineId: number; code: string; initial: TimesByDay | undefined; onClose: () => void; onSaved: () => void }) {
  const toText = (l?: { time: string; direction: string }[]) => (l ?? []).map((x) => (x.direction ? `${x.time} ${x.direction}` : x.time)).join('\n');
  const [t, setT] = useState<Record<DayType, string>>({ util: toText(initial?.util), sabado: toText(initial?.sabado), domingo: toText(initial?.domingo) });
  const [err, setErr] = useState<string | null>(null);
  const parseDay = (txt: string) => txt.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = /^(\d{1,2})[:h.]?(\d{2})\s*(.*)$/.exec(l);
    if (!m) throw new Error(`Horário inválido: "${l}". Use HH:MM.`);
    return { time: `${m[1].padStart(2, '0')}:${m[2]}`, direction: m[3] ?? '' };
  });
  const save = async () => {
    try {
      await send('PUT', `/api/lines/${lineId}/times`, { util: parseDay(t.util), sabado: parseDay(t.sabado), domingo: parseDay(t.domingo) });
      onSaved();
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal title={`Horários da linha ${code}`} wide onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancelar</button><button className="btn btn-primary" onClick={() => void save()}>Salvar</button></>}>
      <p className="muted small">Um horário de partida por linha (ex.: <code>05:40</code> ou <code>05:40 ida</code>). Estes horários ajudam a montar os serviços.</p>
      <div className="times-grid">
        {(['util', 'sabado', 'domingo'] as DayType[]).map((d) => (
          <label key={d} className="field">
            <span className="field-label">{DAY_LABEL[d]} ({t[d].split('\n').filter((x) => x.trim()).length})</span>
            <textarea rows={14} className="mono" value={t[d]} onChange={(e) => setT({ ...t, [d]: e.target.value })} />
          </label>
        ))}
      </div>
      {err && <div className="alert alert-err">{err}</div>}
    </Modal>
  );
}

/**
 * Importa linha e horários a partir do texto copiado da página da linha no Moovit.
 * (O Moovit bloqueia acesso automático; a pessoa abre a página, copia tudo e cola aqui.)
 */
export function MoovitImport({ lines, times, initialCode, onClose, onDone }: {
  lines: Line[]; times: Record<number, TimesByDay>; initialCode?: string; onClose: () => void; onDone: () => void;
}) {
  const [code, setCode] = useState(initialCode ?? '');
  const [desc, setDesc] = useState('');
  const [text, setText] = useState('');
  const [link, setLink] = useState('');
  const [fallback, setFallback] = useState<MoovitDay | ''>('');
  const [every, setEvery] = useState<Record<MoovitDay, number>>({ util: 20, sabado: 30, domingo: 40 });
  const [useRange, setUseRange] = useState<Record<MoovitDay, boolean>>({ util: false, sabado: false, domingo: false });
  const [mode, setMode] = useState<'substituir' | 'mesclar'>('substituir');
  const [direction, setDirection] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const p = useMemo(() => parseMoovitText(text, fallback || null), [text, fallback]);
  const lineCode = (code.trim() || p.code || '').toUpperCase();
  const existing = lines.find((l) => l.code.trim().toUpperCase() === lineCode);
  const final = useMemo(() => {
    const out = {} as Record<MoovitDay, string[]>;
    for (const d of ['util', 'sabado', 'domingo'] as const) {
      const r = p.ranges[d];
      out[d] = p.times[d].length ? p.times[d] : r && useRange[d] ? spreadTimes(r.first, r.last, every[d]) : [];
    }
    return out;
  }, [p, useRange, every]);
  const total = final.util.length + final.sabado.length + final.domingo.length;
  const search = `https://www.google.com/search?q=${encodeURIComponent(`moovit linha ${lineCode || ''} ônibus Brasília DF`)}`;
  const linkCode = moovitUrlCode(link);
  // link do Moovit colado (no campo do link ou no do texto): guarda o link e já preenche o código
  const applyLink = (v: string) => { setLink(v); const c = moovitUrlCode(v); if (c && !code.trim()) setCode(c); };
  const onText = (v: string) => { if (moovitUrlCode(v)) { applyLink(v.trim()); setText(''); } else setText(v); };

  const save = async () => {
    if (!lineCode) { setErr('Informe o código da linha.'); return; }
    if (!total) { setErr('Nenhum horário reconhecido. Cole o texto da página da linha ou use as faixas de horário.'); return; }
    setBusy(true); setErr(null);
    try {
      let id = existing?.id;
      const description = desc.trim() || p.description || existing?.description || null;
      if (id) await send('PUT', `/api/lines/${id}`, { code: existing!.code, description, active: existing!.active });
      else id = (await send<{ id: number }>('POST', '/api/lines', { code: lineCode, description, active: true })).id;
      const prev = times[id];
      const body: Record<string, unknown> = { source: 'moovit' };
      for (const d of ['util', 'sabado', 'domingo'] as const) {
        const novos = final[d].map((t) => ({ time: t, direction: direction.trim() }));
        const antigos = prev?.[d] ?? [];
        // substituir: só troca os dias que vieram do Moovit; mesclar: junta sem repetir
        body[d] = !novos.length ? antigos : mode === 'substituir' ? novos
          : [...antigos, ...novos.filter((n) => !antigos.some((a) => a.time === n.time && a.direction === n.direction))].sort((a, b) => a.time.localeCompare(b.time));
      }
      await send('PUT', `/api/lines/${id}/times`, body);
      onDone();
    } catch (e) { setErr(e instanceof ApiError ? e.message : (e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Modal title="Importar linha do Moovit" wide onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Fechar</button>
      <button className="btn btn-primary" disabled={busy || !total || !lineCode} onClick={() => void save()}>{existing ? 'Atualizar' : 'Cadastrar'} linha {lineCode} ({total} horários)</button>
    </>}>
      <ol className="gtfs-steps">
        <li>Abra a página da linha no Moovit (site ou app).{' '}
          {linkCode ? <a href={link.trim()} target="_blank" rel="noopener">Abrir a página da linha {linkCode} no Moovit ↗</a>
            : <a href={search} target="_blank" rel="noopener">Procurar a linha {lineCode} no Moovit ↗</a>}
        </li>
        <li>Na página da linha, selecione tudo (<b>Ctrl+A</b> ou "Selecionar tudo"), copie e cole abaixo.</li>
        <li>Confira os horários reconhecidos e toque em <b>Cadastrar</b>. Depois dá para ajustar em "Horários".</li>
      </ol>
      <div className="form-grid two">
        <Field label="Código da linha" hint={p.code && !code ? `Encontrado no texto: ${p.code}` : existing ? 'Linha já cadastrada: será atualizada.' : undefined}>
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder={p.code ?? 'Ex.: 0.783'} maxLength={30} />
        </Field>
        <Field label="Descrição / itinerário" hint={p.description && !desc ? `Do texto: ${p.description}` : undefined}>
          <input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder={p.description ?? existing?.description ?? 'Ex.: Sobradinho II / Rodoviária'} maxLength={200} />
        </Field>
      </div>
      <Field label="Link da linha no Moovit (opcional)" hint={link.trim() && !linkCode ? 'Não parece um link de linha do Moovit.' : linkCode ? `Linha ${linkCode} — abra pelo link do passo 1 e copie a página.` : 'Cole o link para preencher o código e abrir a página certa.'}>
        <input type="url" value={link} onChange={(e) => applyLink(e.target.value)} placeholder="https://moovitapp.com/…" />
      </Field>
      <Field label="Texto copiado do Moovit">
        <textarea rows={8} value={text} onChange={(e) => onText(e.target.value)} placeholder="Cole aqui o conteúdo da página da linha no Moovit…" />
      </Field>
      <div className="form-grid two">
        <Field label="Horários sem dia indicado são de" hint="Use se você colou só a lista de horários de um dia.">
          <select value={fallback} onChange={(e) => setFallback(e.target.value as MoovitDay | '')}>
            <option value="">— ignorar —</option><option value="util">Dias úteis</option><option value="sabado">Sábado</option><option value="domingo">Domingo</option>
          </select>
        </Field>
        <Field label="Sentido (opcional)" hint="Ex.: ida, volta. Vai junto de cada horário.">
          <input value={direction} onChange={(e) => setDirection(e.target.value)} maxLength={40} />
        </Field>
      </div>
      {text.trim() && (
        <div className="mv-preview">
          {(['util', 'sabado', 'domingo'] as const).map((d) => {
            const r = p.ranges[d];
            return (
              <div key={d} className="mv-day">
                <b>{DAY_LABEL[d]}</b>
                {p.times[d].length ? <span>{p.times[d].length} partidas: {p.times[d].slice(0, 6).join(', ')}{p.times[d].length > 6 ? '…' : ''}</span>
                  : r ? (
                    <span>
                      Funciona {r.first}–{r.last}.{' '}
                      <label className="check mv-inline"><input type="checkbox" checked={useRange[d]} onChange={(e) => setUseRange({ ...useRange, [d]: e.target.checked })} /> gerar partidas a cada</label>
                      {' '}<input type="number" min={5} max={180} value={every[d]} onChange={(e) => setEvery({ ...every, [d]: Number(e.target.value) || 30 })} className="mv-every" /> min
                      {useRange[d] && <> → {final[d].length} partidas</>}
                    </span>
                  ) : <span className="muted">nada encontrado</span>}
              </div>
            );
          })}
        </div>
      )}
      {existing && times[existing.id] && (
        <div className="seg" style={{ marginTop: '.6rem' }}>
          <button className={mode === 'substituir' ? 'on' : ''} onClick={() => setMode('substituir')}>Substituir horários dos dias importados</button>
          <button className={mode === 'mesclar' ? 'on' : ''} onClick={() => setMode('mesclar')}>Juntar com os atuais</button>
        </div>
      )}
      {err && <div className="alert alert-err">{err}</div>}
    </Modal>
  );
}

const MOOVIT_BSB_LINES = 'https://moovitapp.com/index/pt-br/transporte_p%C3%BAblico-lines-Brasilia-1702-853015';

/** Cadastra várias linhas de uma vez a partir da lista copiada da página de índice do Moovit. */
export function MoovitLinesImport({ lines, onClose, onDone }: { lines: Line[]; onClose: () => void; onDone: (r: { created: number; updated: number }) => void }) {
  const [text, setText] = useState('');
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [updateDesc, setUpdateDesc] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const items = useMemo(() => parseMoovitLineList(text), [text]);
  const byCode = useMemo(() => new Map(lines.map((l) => [l.code.trim().toUpperCase(), l])), [lines]);
  const chosen = items.filter((i) => !skip.has(i.code));
  const novas = chosen.filter((i) => !byCode.has(i.code)).length;
  const toggle = (c: string) => setSkip((s) => { const n = new Set(s); if (n.has(c)) n.delete(c); else n.add(c); return n; });

  const save = async () => {
    setBusy(true); setErr(null);
    try { onDone(await send<{ created: number; updated: number }>('POST', '/api/lines/bulk', { lines: chosen, updateDescriptions: updateDesc })); }
    catch (e) { setErr(e instanceof ApiError ? e.message : (e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Modal title="Importar lista de linhas do Moovit" wide onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Fechar</button>
      <button className="btn btn-primary" disabled={busy || !chosen.length} onClick={() => void save()}>Importar {chosen.length} linhas ({novas} novas)</button>
    </>}>
      <ol className="gtfs-steps">
        <li>Abra a lista de linhas de Brasília no Moovit: <a href={MOOVIT_BSB_LINES} target="_blank" rel="noopener">abrir no Moovit ↗</a></li>
        <li>Selecione tudo (<b>Ctrl+A</b> no computador, ou "Selecionar tudo" no celular), copie e cole abaixo. Se a lista tiver várias páginas ou empresas, cole uma de cada vez.</li>
        <li>Confira as linhas reconhecidas e toque em <b>Importar</b>. Os horários de cada linha vêm depois, pelo botão "Importar do Moovit".</li>
      </ol>
      <Field label="Texto copiado do Moovit">
        <textarea rows={7} value={text} onChange={(e) => { setText(e.target.value); setSkip(new Set()); }} placeholder="Cole aqui a lista de linhas…" />
      </Field>
      {text.trim() && !items.length && <p className="muted small">Nenhuma linha reconhecida. Cada linha precisa começar pelo código (ex.: 0.111 Rodoviária / Esplanada).</p>}
      {items.length > 0 && (<>
        <label className="check"><input type="checkbox" checked={updateDesc} onChange={(e) => setUpdateDesc(e.target.checked)} /> Atualizar a descrição das linhas já cadastradas (sem marcar, só preenche as que estão sem descrição)</label>
        <div className="table-wrap mv-list"><table className="table">
          <thead><tr><th><input type="checkbox" aria-label="Marcar todas" checked={!skip.size} onChange={(e) => setSkip(e.target.checked ? new Set() : new Set(items.map((i) => i.code)))} /></th><th>Código</th><th>Descrição</th><th>Situação</th></tr></thead>
          <tbody>
            {items.map((i) => {
              const ex = byCode.get(i.code);
              return (
                <tr key={i.code} className={skip.has(i.code) ? 'muted' : ''}>
                  <td><input type="checkbox" aria-label={`Importar ${i.code}`} checked={!skip.has(i.code)} onChange={() => toggle(i.code)} /></td>
                  <td><b>{i.code}</b></td>
                  <td>{i.description || <span className="muted">—</span>}</td>
                  <td className="small">{!ex ? <span className="badge badge-ok">nova</span> : <span className="muted">já cadastrada</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      </>)}
      {err && <div className="alert alert-err">{err}</div>}
    </Modal>
  );
}

/** Importa linhas e horários de uma planilha (.xlsx ou .csv) com uma partida por linha. */
export function PlanilhaImport({ lines, onClose, onDone }: { lines: Line[]; onClose: () => void; onDone: (r: { created: number; updated: number }) => void }) {
  const [res, setRes] = useState<PlanResult | null>(null);
  const [file, setFile] = useState('');
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const byCode = useMemo(() => new Map(lines.map((l) => [l.code.trim().toUpperCase(), l])), [lines]);
  const chosen = (res?.lines ?? []).filter((l) => !skip.has(l.code));

  const read = async (f: File | undefined) => {
    if (!f) return;
    setErr(null); setRes(null); setSkip(new Set()); setFile(f.name);
    try {
      const sheets = /\.csv$/i.test(f.name) ? readCsv(await f.text()) : readXlsx(await f.arrayBuffer());
      const r = parseTimesSheets(sheets);
      if (!r) setErr('Não achei uma aba com as colunas Linha, Tipo de dia e Partida (horário).');
      else setRes(r);
    } catch (e) { setErr((e as Error).message || 'Não foi possível ler o arquivo.'); }
  };

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      let created = 0; let updated = 0;
      for (let i = 0; i < chosen.length; i += 100) {
        const r = await send<{ created: number; updated: number }>('POST', '/api/lines/import', { lines: chosen.slice(i, i + 100), source: 'planilha' });
        created += r.created; updated += r.updated;
      }
      onDone({ created, updated });
    } catch (e) { setErr(e instanceof ApiError ? e.message : (e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Modal title="Importar planilha de horários" wide onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Fechar</button>
      <button className="btn btn-primary" disabled={busy || !chosen.length} onClick={() => void save()}>{busy ? 'Importando…' : `Importar ${chosen.length} linhas`}</button>
    </>}>
      <p className="muted small">
        A planilha precisa de uma aba com uma partida por linha e as colunas <b>Linha</b>, <b>Tipo de dia</b> (Dias úteis, Sábado, Domingo e feriados) e <b>Partida</b>.
        Se tiver <b>Itinerário</b> ou <b>Sentido</b>, também são lidos. Os horários das linhas importadas são substituídos pelos da planilha.
      </p>
      <label className="btn" style={{ alignSelf: 'flex-start' }}>
        Escolher arquivo (.xlsx ou .csv)
        <input type="file" hidden accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }} />
      </label>
      {file && <p className="small">{file}{res && <> · aba <b>{res.sheet}</b> · {res.lines.length} linhas{res.ignored ? ` · ${res.ignored} linhas da planilha ignoradas` : ''}</>}</p>}
      {res && (
        <div className="table-wrap mv-list"><table className="table">
          <thead><tr>
            <th><input type="checkbox" aria-label="Marcar todas" checked={!skip.size} onChange={(e) => setSkip(e.target.checked ? new Set() : new Set(res.lines.map((l) => l.code)))} /></th>
            <th>Linha</th><th>Itinerário</th><th>Úteis</th><th>Sáb</th><th>Dom</th><th>Situação</th>
          </tr></thead>
          <tbody>
            {res.lines.map((l) => (
              <tr key={l.code} className={skip.has(l.code) ? 'muted' : ''}>
                <td><input type="checkbox" aria-label={`Importar ${l.code}`} checked={!skip.has(l.code)} onChange={() => setSkip((s) => { const n = new Set(s); if (n.has(l.code)) n.delete(l.code); else n.add(l.code); return n; })} /></td>
                <td><b>{l.code}</b></td>
                <td className="small">{l.description || <span className="muted">—</span>}</td>
                <td>{l.times.util.length}</td><td>{l.times.sabado.length}</td><td>{l.times.domingo.length}</td>
                <td className="small">{byCode.has(l.code) ? <span className="muted">atualiza</span> : <span className="badge badge-ok">nova</span>}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {err && <div className="alert alert-err">{err}</div>}
    </Modal>
  );
}
