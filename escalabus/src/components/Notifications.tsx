import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { get } from '../api';
import { useApp } from '../state';
import { Icon } from './Icons';
import { todayLocal } from '../../shared/time';

export interface Notice { id: string; level: 'err' | 'warn' | 'info'; title: string; text: string; to: string }

const SEEN_KEY = 'escalabus-notices-seen';
const readSeen = (): string[] => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]') as string[]; } catch { return []; } };
const writeSeen = (ids: string[]) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify(ids.slice(-300))); } catch { /* sem armazenamento */ } };
const canNotify = () => typeof Notification !== 'undefined';

/** Sino com a central de avisos (escalas pendentes, vagas, faltas e sobras, acessos da equipe). */
export function NotificationBell({ className }: { className: string }) {
  const { me, online } = useApp();
  const loc = useLocation();
  const [list, setList] = useState<Notice[]>([]);
  const [seen, setSeen] = useState<string[]>(readSeen);
  const [open, setOpen] = useState(false);
  const [perm, setPerm] = useState(canNotify() ? Notification.permission : 'denied');
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef(new Set<string>(readSeen()));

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

  const all = useMemo(() => [...local, ...list], [local, list]);
  const unread = all.filter((n) => !seen.includes(n.id));

  // alerta no aparelho para avisos novos importantes (com o app aberto ou em segundo plano)
  useEffect(() => {
    if (perm !== 'granted') return;
    for (const n of unread) {
      if (n.level === 'info' || shown.current.has(n.id)) continue;
      shown.current.add(n.id);
      const opts = { body: n.text, tag: n.id, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: n.to } };
      void (async () => { try { const r = await navigator.serviceWorker?.getRegistration(); if (r) await r.showNotification(n.title, opts); else new Notification(n.title, opts); } catch { /* ignora */ } })();
    }
  }, [unread, perm]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  useEffect(() => { setOpen(false); }, [loc.pathname]);

  const markAll = () => { const ids = [...new Set([...seen, ...all.map((n) => n.id)])]; setSeen(ids); writeSeen(ids); };
  const enable = async () => { if (canNotify()) setPerm(await Notification.requestPermission()); };

  return (
    <div className="nt" ref={box}>
      <button className={className} onClick={() => setOpen((v) => !v)} aria-label={`Notificações${unread.length ? ` (${unread.length} novas)` : ''}`} aria-expanded={open} title="Notificações">
        <Icon.bell />{unread.length > 0 && <i className="nt-count">{unread.length > 9 ? '9+' : unread.length}</i>}
      </button>
      {open && (
        <div className="nt-panel" role="dialog" aria-label="Notificações">
          <div className="nt-head">
            <strong>Notificações</strong>
            {unread.length > 0 && <button className="link-btn" onClick={markAll}>Marcar como lidas</button>}
          </div>
          {all.length === 0 ? <p className="nt-empty"><Icon.check /> Tudo em dia. Nenhum aviso.</p> : (
            <ul className="nt-list">
              {all.map((n) => (
                <li key={n.id} className={seen.includes(n.id) ? '' : 'unread'}>
                  <Link to={n.to} onClick={() => { const ids = [...new Set([...seen, n.id])]; setSeen(ids); writeSeen(ids); }}>
                    <span className={`nt-ic nt-${n.level}`}>{n.level === 'info' ? <Icon.calendar /> : <Icon.alert />}</span>
                    <span className="nt-text"><b>{n.title}</b><small>{n.text}</small></span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {canNotify() && perm === 'default' && <button className="btn btn-sm btn-block nt-enable" onClick={() => void enable()}><Icon.bell /> Receber alertas neste aparelho</button>}
          {perm === 'denied' && canNotify() && <p className="nt-foot">Alertas do aparelho bloqueados no navegador.</p>}
        </div>
      )}
    </div>
  );
}
