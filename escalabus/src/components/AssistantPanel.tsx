import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ApiError, get, send } from '../api';
import { useApp } from '../state';
import { Icon } from './Icons';
import { addDays, fmtDate, todayLocal } from '../../shared/time';
import { mondayOf } from '../../shared/week';

interface LogItem { at: string; username: string; monday: string | null; prompt: string; reply: string }
interface Msg { id: string; who: 'eu' | 'ia'; text: string; monday: string | null; at: string; user?: string }
const EXAMPLES = [
  'Qual a escala do Edson nesta semana?',
  'Quem está livre na sexta para cobrir uma falta?',
  'Quem fez mais hora extra este mês?',
  'Monte a escala desta semana.',
  'A Kamila Texeira está de atestado na quarta e na quinta.',
];
const toMsgs = (log: LogItem[]): Msg[] => [...log].reverse().flatMap((x, i) => [
  { id: `q${i}`, who: 'eu' as const, text: x.prompt, monday: x.monday, at: x.at, user: x.username },
  { id: `a${i}`, who: 'ia' as const, text: x.reply, monday: x.monday, at: x.at },
]);
const hhmm = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); };

/** Abre o chat de qualquer tela (ex.: botão "Assistente" da escala da semana). */
export const openAssistant = () => window.dispatchEvent(new Event('escalabus:assistant-open'));

/**
 * Assistente de escalas em balão flutuante: conversa em português que monta ou ajusta a escala
 * da semana escolhida e salva como rascunho para revisão.
 */
export function AssistantChat() {
  const { online } = useApp();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [monday, setMonday] = useState(() => mondayOf(todayLocal()));
  const box = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);

  // a semana do chat acompanha a escala da semana aberta na tela
  useEffect(() => {
    if (loc.pathname.startsWith('/semana')) {
      const p = new URLSearchParams(loc.search).get('semana');
      setMonday(mondayOf(p || todayLocal()));
    }
  }, [loc.pathname, loc.search]);

  useEffect(() => {
    const h = () => setOpen(true);
    window.addEventListener('escalabus:assistant-open', h);
    return () => window.removeEventListener('escalabus:assistant-open', h);
  }, []);

  useEffect(() => {
    if (!open) return;
    get<{ enabled: boolean; log: LogItem[] }>('/api/assistant').then((r) => { setEnabled(r.enabled); setMsgs(toMsgs(r.log)); }).catch((e) => setErr((e as Error).message));
    const t = window.setTimeout(() => box.current?.focus(), 50);
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', k);
    return () => { window.clearTimeout(t); document.removeEventListener('keydown', k); };
  }, [open]);

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [msgs, busy, open]);

  const ask = async (q?: string) => {
    const msg = (q ?? text).trim();
    if (msg.length < 3 || busy) return;
    const now = new Date().toISOString();
    setMsgs((m) => [...m, { id: `u${now}`, who: 'eu', text: msg, monday, at: now, user: 'você' }]);
    setText(''); setBusy(true); setErr(null);
    try {
      const r = await send<{ reply: string; applied: unknown }>('POST', '/api/assistant', { monday, message: msg });
      setMsgs((m) => [...m, { id: `r${Date.now()}`, who: 'ia', text: r.reply, monday, at: new Date().toISOString() }]);
      if (r.applied) window.dispatchEvent(new CustomEvent('escalabus:week-changed', { detail: { monday } }));
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
      setText(msg);
    } finally { setBusy(false); box.current?.focus(); }
  };

  return (
    <>
      {!open && (
        <button className="ai-fab" onClick={() => setOpen(true)} aria-label="Abrir o assistente de escalas" title="Assistente de escalas">
          <Icon.chat />
        </button>
      )}
      {open && (
        <section className="ai-chat" role="dialog" aria-label="Assistente de escalas">
          <header className="ai-chat-head">
            <span className="ai-chat-avatar"><Icon.chat /></span>
            <div className="ai-chat-title">
              <strong>Assistente de escalas</strong>
              <span className="ai-week">
                <button onClick={() => setMonday(addDays(monday, -7))} aria-label="Semana anterior"><Icon.chevronLeft /></button>
                Semana de {fmtDate(monday).slice(0, 5)} a {fmtDate(addDays(monday, 4)).slice(0, 5)}
                <button onClick={() => setMonday(addDays(monday, 7))} aria-label="Próxima semana"><Icon.chevronRight /></button>
              </span>
            </div>
            <button className="ai-chat-x" onClick={() => setOpen(false)} aria-label="Fechar o assistente">✕</button>
          </header>

          <div className="ai-chat-body">
            {enabled === false && (
              <div className="ai-note">
                O assistente ainda não está ligado: falta a chave da OpenAI no servidor (variável <code>OPENAI_API_KEY</code> na Vercel). Depois de cadastrar, é preciso publicar de novo.
              </div>
            )}
            {msgs.length === 0 && enabled !== false && (
              <div className="ai-hello">
                <p>Olá! Pergunte sobre escalas, horas, faltas e linhas, ou peça mudanças na escala da semana escolhida acima. O que eu alterar fica salvo como <b>rascunho</b> para você revisar.</p>
                <div className="ai-examples">{EXAMPLES.map((x) => <button key={x} className="chip" onClick={() => void ask(x)} disabled={busy || !online}>{x}</button>)}</div>
              </div>
            )}
            {msgs.map((m) => (
              <div key={m.id} className={`ai-msg ${m.who === "eu" ? "from-me" : "from-ai"}`}>
                <div className="ai-bubble">{m.text.split('\n').map((l, k) => <p key={k}>{l}</p>)}</div>
                <span className="ai-meta">{m.who === 'eu' && m.user && m.user !== 'você' ? `${m.user} · ` : ''}{hhmm(m.at)}{m.monday && m.monday !== monday ? ` · semana ${fmtDate(m.monday).slice(0, 5)}` : ''}</span>
              </div>
            ))}
            {busy && <div className="ai-msg from-ai"><div className="ai-bubble ai-typing"><span /><span /><span /></div></div>}
            {err && <div className="alert alert-err">{err}</div>}
            <div ref={end} />
          </div>

          <form className="ai-chat-input" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
            <textarea ref={box} rows={1} value={text} disabled={busy} placeholder={online ? 'Escreva seu pedido…' : 'Sem conexão'}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(); } }} />
            <button type="submit" className="ai-send-btn" disabled={busy || !online || text.trim().length < 3 || enabled === false} aria-label="Enviar"><Icon.send /></button>
          </form>
        </section>
      )}
    </>
  );
}
