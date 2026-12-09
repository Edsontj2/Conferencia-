import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { get, send } from '../api';
import { useApp } from '../state';
import { Icon } from './Icons';
import { todayLocal } from '../../shared/time';

export interface Notice { id: string; level: 'err' | 'warn' | 'info'; title: string; text: string; to: string }

const SEEN_KEY = 'escalabus-notices-seen';
const readSeen = (): string[] => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]') as string[]; } catch { return []; } };
const writeSeen = (ids: string[]) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify(ids.slice(-300))); } catch { /* sem armazenamento */ } };
// avisos limpos: guardados no servidor (vale em todos os aparelhos); aqui fica a cópia para sumir na hora e para os avisos locais
const GONE_KEY = 'escalabus-notices-cleared';
const readGone = (): string[] => { try { return JSON.parse(localStorage.getItem(GONE_KEY) ?? '[]') as string[]; } catch { return []; } };
const writeGone = (ids: string[]) => { try { localStorage.setItem(GONE_KEY, JSON.stringify(ids.slice(-300))); } catch { /* sem armazenamento */ } };
const canNotify = () => typeof Notification !== 'undefined';
const canPush = () => canNotify() && 'serviceWorker' in navigator && 'PushManager' in window;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const b64ToBytes = (b64: string) => {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
/** Assina o push deste aparelho e registra no servidor. */
async function subscribePush(): Promise<void> {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const { publicKey } = await get<{ publicKey: string }>('/api/push/key');
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
  }
  const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await send('POST', '/api/push/subscribe', { endpoint: j.endpoint, keys: j.keys });
}

/** Sino com a central de avisos (escalas pendentes, vagas, faltas e sobras, acessos da equipe). */
export function NotificationBell({ className, primary = false }: { className: string; primary?: boolean }) {
  const { me, online } = useApp();
  const loc = useLocation();
  const [list, setList] = useState<Notice[]>([]);
  const [seen, setSeen] = useState<string[]>(readSeen);
  const [gone, setGone] = useState<string[]>(readGone);
  const [open, setOpen] = useState(false);
  const [perm, setPerm] = useState(canNotify() ? Notification.permission : 'denied');
  const box = useRef<HTMLDivElement>(null);
  const [pushOn, setPushOn] = useState(false);
  const [pushMsg, setPushMsg] = useState<string | null>(null);

  const local = useMemo<Notice[]>(() => [
    ...(me?.mustChange ? [{ id: 'senha-padrao', level: 'err' as const, title: 'Senha padrão em uso', text: 'Troque a senha em Configurações → Minha senha.', to: '/configuracoes' }] : []),
    ...(!online ? [{ id: `offline-${todayLocal()}`, level: 'warn' as const, title: 'Sem conexão', text: 'Mostrando a última cópia; alterações bloqueadas.', to: '/' }] : []),
  ], [me?.mustChange, online]);

  const load = useCallback(async () => {
    if (!online) return;
    try { setList(await get<Notice[]>(`/api/notifications?today=${todayLocal()}`)); } catch { /* mantém a lista anterior */ }
  }, [online]);
  useEffect(() => { void load(); }, [load, loc.pathname]);
  useEffect(() => { const t = setInterval(() => void load(), 120_000); return () => clearInterval(t); }, [load]);

  const all = useMemo(() => [...local, ...list].filter((n) => !gone.includes(n.id)), [local, list, gone]);
  const clear = (ids: string[]) => {
    if (!ids.length) return;
    const next = [...new Set([...gone, ...ids])];
    setGone(next); writeGone(next);
    send('POST', '/api/notifications/dismiss', { ids }).catch(() => { /* offline: some só neste aparelho */ });
  };
  const unread = all.filter((n) => !seen.includes(n.id));

  // mantém a assinatura de push sincronizada com o servidor (uma vez, num só sino)
  useEffect(() => {
    if (!primary || !canPush()) return;
    // ao abrir o app, limpa as notificações já entregues (os avisos ficam no sino)
    void navigator.serviceWorker.getRegistration().then((r) => r?.getNotifications()).then((ns) => ns?.forEach((n) => n.close())).catch(() => { /* ignora */ });
    if (!online || Notification.permission !== 'granted') return;
    subscribePush().then(() => setPushOn(true)).catch(() => setPushOn(false));
  }, [primary, online]);
  useEffect(() => {
    if (!open || !canPush()) return;
    navigator.serviceWorker.getRegistration().then((r) => r?.pushManager.getSubscription()).then((sub) => setPushOn(!!sub)).catch(() => { /* ignora */ });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  useEffect(() => { setOpen(false); }, [loc.pathname]);

  const markAll = () => { const ids = [...new Set([...seen, ...all.map((n) => n.id)])]; setSeen(ids); writeSeen(ids); };
  const enable = async () => {
    setPushMsg(null);
    try {
      const p = await Notification.requestPermission();
      setPerm(p);
      if (p !== 'granted') return;
      await subscribePush();
      setPushOn(true);
      await send('POST', '/api/push/test', {});
      setPushMsg('Pronto! Os avisos chegam neste aparelho mesmo com o app fechado.');
    } catch (e) { setPushMsg(`Não foi possível ativar: ${(e as Error).message}`); }
  };

  return (
    <div className="nt" ref={box}>
      <button className={className} onClick={() => setOpen((v) => !v)} aria-label={`Notificações${unread.length ? ` (${unread.length} novas)` : ''}`} aria-expanded={open} title="Notificações">
        <Icon.bell />{unread.length > 0 && <i className="nt-count">{unread.length > 9 ? '9+' : unread.length}</i>}
      </button>
      {open && (
        <div className="nt-panel" role="dialog" aria-label="Notificações">
          <div className="nt-head">
            <strong>Notificações</strong>
            <span className="nt-actions">
              {unread.length > 0 && <button className="link-btn" onClick={markAll}>Marcar como lidas</button>}
              {all.length > 0 && <button className="link-btn" onClick={() => clear(all.map((n) => n.id))}>Limpar tudo</button>}
            </span>
          </div>
          {all.length === 0 ? <p className="nt-empty"><Icon.check /> Tudo em dia. Nenhum aviso.</p> : (
            <ul className="nt-list">
              {all.map((n) => (
                <li key={n.id} className={seen.includes(n.id) ? '' : 'unread'}>
                  <Link to={n.to} onClick={() => { const ids = [...new Set([...seen, n.id])]; setSeen(ids); writeSeen(ids); }}>
                    <span className={`nt-ic nt-${n.level}`}>{n.level === 'info' ? <Icon.calendar /> : <Icon.alert />}</span>
                    <span className="nt-text"><b>{n.title}</b><small>{n.text}</small></span>
                  </Link>
                  <button className="nt-x" onClick={() => clear([n.id])} aria-label={`Limpar: ${n.title}`} title="Limpar este aviso">✕</button>
                </li>
              ))}
            </ul>
          )}
          {canPush() ? (
            perm === 'denied' ? <p className="nt-foot">Alertas bloqueados. Libere em Ajustes → Notificações → EscalaBus.</p>
              : (perm !== 'granted' || !pushOn) ? <button className="btn btn-sm btn-block nt-enable" onClick={() => void enable()}><Icon.bell /> Receber alertas neste aparelho (mesmo com o app fechado)</button>
              : <p className="nt-foot"><Icon.check /> Alertas ativados neste aparelho.</p>
          ) : isIos() ? <p className="nt-foot">Para receber alertas no iPhone, abra o EscalaBus pelo ícone da tela de início (Compartilhar → Adicionar à Tela de Início).</p> : null}
          {pushMsg && <p className="nt-foot">{pushMsg}</p>}
        </div>
      )}
    </div>
  );
}
