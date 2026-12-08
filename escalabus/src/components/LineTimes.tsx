import { useMemo, useState } from 'react';
import { ApiError, send } from '../api';
import { Modal } from './ui';
import { readGtfsIndex, readGtfsTimes, type DayType, type GtfsIndex } from '../lib/gtfs';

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
