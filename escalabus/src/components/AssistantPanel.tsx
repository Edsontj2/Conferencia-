import { useEffect, useRef, useState } from 'react';
import { ApiError, get, send } from '../api';
import { Icon } from './Icons';

interface LogItem { at: string; username: string; monday: string | null; prompt: string; reply: string }
const EXAMPLES = [
  'Monte a escala desta semana.',
  'O João Benedito entra às 6 da manhã no .6 a semana toda.',
  'A Kamila Texeira está de atestado na quarta e na quinta.',
  'Troque o motorista da linha 0.783 das 05:00 na sexta pelo Renan Alves.',
];

/** Conversa com o assistente (OpenAI): pedidos em português que viram a escala da semana. */
export function AssistantPanel({ monday, onApplied, onClose }: { monday: string; onApplied: () => void; onClose: () => void }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [log, setLog] = useState<LogItem[]>([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    get<{ enabled: boolean; log: LogItem[] }>('/api/assistant').then((r) => { setEnabled(r.enabled); setLog(r.log); }).catch((e) => setErr(e.message));
    box.current?.focus();
  }, []);

  const ask = async () => {
    if (!msg.trim()) return;
    setBusy(true); setErr(null);
    const text = msg.trim();
    try {
      const r = await send<{ reply: string; applied: unknown }>('POST', '/api/assistant', { monday, message: text });
      setLog((l) => [{ at: new Date().toISOString(), username: 'você', monday, prompt: text, reply: r.reply }, ...l]);
      setMsg('');
      if (r.applied) onApplied();
    } catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); } finally { setBusy(false); }
  };

  return (
    <section className="ai-panel">
      <div className="ai-head">
        <h2><Icon.dice /> Assistente de escalas</h2>
        <button className="btn-icon" onClick={onClose} aria-label="Fechar">✕</button>
      </div>
      {enabled === false && (
        <div className="alert alert-warn">
          O assistente precisa de uma chave da OpenAI. Crie em <b>platform.openai.com → API keys</b> e cadastre na Vercel em
          <b> Settings → Environment Variables</b> com o nome <code>OPENAI_API_KEY</code>. Depois, faça um novo deploy.
        </div>
      )}
      <p className="muted small">Escreva como falaria com a escaladora. O assistente monta ou ajusta a escala da semana aberta e salva como rascunho para você revisar.</p>
      <div className="ai-examples">{EXAMPLES.map((x) => <button key={x} className="chip" onClick={() => setMsg(x)}>{x}</button>)}</div>
      <textarea ref={box} rows={3} value={msg} disabled={busy} onChange={(e) => setMsg(e.target.value)} placeholder="Ex.: Monte a escala desta semana. O fulano entra às 6 da manhã no .6."
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void ask(); }} />
      <div className="ai-send">
        <span className="muted small">Ctrl+Enter envia</span>
        <button className="btn btn-primary" disabled={busy || !msg.trim() || enabled === false} onClick={() => void ask()}>{busy ? 'Pensando…' : 'Enviar'}</button>
      </div>
      {err && <div className="alert alert-err">{err}</div>}
      <div className="ai-log">
        {log.map((x, i) => (
          <div key={i} className="ai-item">
            <div className="ai-q"><b>{x.username}:</b> {x.prompt}</div>
            <div className="ai-a">{x.reply.split('\n').map((l, k) => <p key={k}>{l}</p>)}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
