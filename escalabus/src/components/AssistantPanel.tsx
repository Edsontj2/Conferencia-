import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, get, send } from '../api';
import { useApp } from '../state';
import { Icon } from './Icons';

interface LogItem { at: string; username: string; monday: string | null; prompt: string; reply: string }
interface Screen { to: string; label: string }
interface Msg { id: string; who: 'eu' | 'ia'; text: string; at: string; user?: string; open?: Screen | null }
interface Reply { reply: string; applied: unknown; weeks?: string[]; weekends?: string[]; open?: Screen | null }
const EXAMPLES = [
  'Qual a escala do Edson nesta semana?',
  'Gere a escala do próximo fim de semana.',
  'Quem está livre na sexta para cobrir uma falta?',
  'Quem fez mais hora extra este mês?',
  'A Kamila Texeira está de atestado na quarta e na quinta.',
];
const toMsgs = (log: LogItem[]): Msg[] => [...log].reverse().flatMap((x, i) => [
  { id: `q${i}`, who: 'eu' as const, text: x.prompt, at: x.at, user: x.username },
  { id: `a${i}`, who: 'ia' as const, text: x.reply, at: x.at },
]);
const hhmm = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); };
const phone = () => window.matchMedia('(max-width: 960px)').matches;

/** Abre o chat de qualquer tela (ex.: botão "Assistente" da escala da semana). */
export const openAssistant = () => window.dispatchEvent(new Event('escalabus:assistant-open'));

/**
 * Assistente em balão flutuante: conversa em português sobre escalas, pessoas, horas e linhas.
 * Descobre as datas pelo que foi escrito, salva alterações como rascunho e abre a tela correspondente.
 */
export function AssistantChat() {
  const { online } = useApp();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const h = () => setOpen(true);
    window.addEventListener('escalabus:assistant-open', h);
    return () => window.removeEventListener('escalabus:assistant-open', h);
  }, []);

  useEffect(() => {
    if (!open) return;
    get<{ enabled: boolean; log: LogItem[] }>('/api/assistant').then((r) => {
      setEnabled(r.enabled);
      // junta o histórico com o que já foi enviado nesta abertura (ex.: pergunta vinda da busca), sem repetir
      const hist = toMsgs(r.log);
      const seen = new Set(hist.map((m) => `${m.who}|${m.text}`));
      setMsgs((cur) => [...hist, ...cur.filter((m) => /^[ur]/.test(m.id) && !seen.has(`${m.who}|${m.text}`))]);
    }).catch((e) => setErr((e as Error).message));
    const t = window.setTimeout(() => box.current?.focus(), 50);
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', k);
    return () => { window.clearTimeout(t); document.removeEventListener('keydown', k); };
  }, [open]);

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [msgs, busy, open]);

  /** Abre a tela; no celular o chat cobre a tela toda, então fecha para mostrar o resultado. */
  const go = (s: Screen) => { navigate(s.to); if (phone()) setOpen(false); };

  const ask = async (q?: string) => {
    const msg = (q ?? text).trim();
    if (msg.length < 3 || busy) return;
    const now = new Date().toISOString();
    setMsgs((m) => [...m, { id: `u${now}`, who: 'eu', text: msg, at: now, user: 'você' }]);
    setText(''); setBusy(true); setErr(null);
    try {
      const r = await send<Reply>('POST', '/api/assistant', { message: msg });
      setMsgs((m) => [...m, { id: `r${Date.now()}`, who: 'ia', text: r.reply, at: new Date().toISOString(), open: r.open }]);
      // telas abertas recarregam o que o assistente salvou
      for (const monday of r.weeks ?? []) window.dispatchEvent(new CustomEvent('escalabus:week-changed', { detail: { monday } }));
      for (const saturday of r.weekends ?? []) window.dispatchEvent(new CustomEvent('escalabus:weekend-changed', { detail: { saturday } }));
      if (r.applied) window.dispatchEvent(new Event('escalabus:changed'));
      if (r.open) go(r.open);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
      setText(msg);
    } finally { setBusy(false); if (!phone()) box.current?.focus(); }
  };

  // pergunta vinda da busca do topo: abre o chat e já envia
  const askRef = useRef(ask);
  askRef.current = ask;
  useEffect(() => {
    const h = (e: Event) => { const t = (e as CustomEvent<{ text: string }>).detail?.text; setOpen(true); if (t) void askRef.current(t); };
    window.addEventListener('escalabus:assistant-ask', h);
    return () => window.removeEventListener('escalabus:assistant-ask', h);
  }, []);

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
              <strong>Assistente</strong>
              <span className="ai-sub">Escalas, pessoas, horas, faltas e linhas</span>
            </div>
            <button className="ai-chat-x" onClick={() => setOpen(false)} aria-label="Fechar o assistente">✕</button>
          </header>

          <div className="ai-chat-body">
            {enabled === false && (
              <div className="ai-note">
                O assistente ainda não está ligado: falta a chave da OpenAI no servidor (<code>OPENAI_API_KEY</code>).
              </div>
            )}
            {msgs.length === 0 && enabled !== false && (
              <div className="ai-hello">
                <p>Olá! Pergunte o que quiser sobre escalas, pessoas, horas, faltas e linhas, ou peça para gerar e ajustar escalas, dizendo o dia ("sábado que vem", "dia 15", "próxima semana"). O que eu alterar fica como <b>rascunho</b> e eu abro a tela para você revisar.</p>
                <div className="ai-examples">{EXAMPLES.map((x) => <button key={x} className="chip" onClick={() => void ask(x)} disabled={busy || !online}>{x}</button>)}</div>
              </div>
            )}
            {msgs.map((m) => (
              <div key={m.id} className={`ai-msg ${m.who === 'eu' ? 'from-me' : 'from-ai'}`}>
                <div className="ai-bubble">
                  {m.text.split('\n').map((l, k) => <p key={k}>{l}</p>)}
                  {m.open && <button className="ai-open" onClick={() => go(m.open!)}><Icon.arrowRight /> Abrir {m.open.label}</button>}
                </div>
                <span className="ai-meta">{m.who === 'eu' && m.user && m.user !== 'você' ? `${m.user} · ` : ''}{hhmm(m.at)}</span>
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
