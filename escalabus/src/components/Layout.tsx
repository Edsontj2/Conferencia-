import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useApp } from '../state';
import { InstallButton } from './InstallButton';
import { Icon } from './Icons';
import { Logo } from './Logo';
import { fmtDateTime } from './ui';

interface NavItem { to: string; label: string; icon: () => ReactNode; end?: boolean }
const NAV: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: Icon.home, end: true },
  { to: '/semana', label: 'Escala da semana', icon: Icon.calendar },
  { to: '/escala', label: 'Fim de semana', icon: Icon.calendar },
  { to: '/ocorrencias', label: 'Faltas e sobras', icon: Icon.swap },
  { to: '/importadas', label: 'Escalas importadas', icon: Icon.upload },
  { to: '/pessoas', label: 'Pessoas', icon: Icon.people },
  { to: '/linhas', label: 'Linhas', icon: Icon.route },
  { to: '/onibus', label: 'Ônibus', icon: Icon.bus },
  { to: '/servicos', label: 'Serviços', icon: Icon.clock },
  { to: '/relatorio', label: 'Relatórios', icon: Icon.chart },
  { to: '/historico', label: 'Histórico', icon: Icon.history },
  { to: '/configuracoes', label: 'Configurações', icon: Icon.settings },
];

const TABS: NavItem[] = [
  { to: '/', label: 'Início', icon: Icon.home, end: true },
  { to: '/semana', label: 'Semana', icon: Icon.calendar },
  { to: '/pessoas', label: 'Pessoas', icon: Icon.people },
];

const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'; };
const todayText = () => new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });

export function Layout() {
  const { me, online, logout, catalogSavedAt } = useApp();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => { setOpen(false); }, [loc.pathname]);
  const initials = (me?.username ?? '?').slice(0, 2).toUpperCase();
  const name = me?.username ? me.username.charAt(0).toUpperCase() + me.username.slice(1) : '';
  const alerts = (me?.mustChange ? 1 : 0) + (online ? 0 : 1);
  const go = (e: FormEvent) => {
    e.preventDefault();
    const t = q.trim().toLowerCase();
    const hit = t && NAV.find((n) => n.label.toLowerCase().includes(t));
    if (hit) { nav(hit.to); setQ(''); }
  };

  return (
    <div className="app">
      <aside className={`sidebar no-print ${open ? 'open' : ''}`} aria-label="Menu principal">
        <div className="sb-brand">
          <Logo size={30} />
          <button className="sb-close" onClick={() => setOpen(false)} aria-label="Fechar menu"><Icon.close /></button>
        </div>
        <div className="sb-profile">
          <div className="avatar avatar-lg">{initials}</div>
          <div className="sb-user-text">
            <strong>{name}</strong>
            <span>{me?.isAdmin ? 'Administrador' : 'Operador'}</span>
          </div>
        </div>
        <nav className="sb-nav">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `sb-link ${isActive ? 'active' : ''}`}>
              <n.icon /><span>{n.label}</span>
            </NavLink>
          ))}
          <a className="sb-link" href="/manual/index.html" target="_blank" rel="noopener"><Icon.report /><span>Manual</span></a>
        </nav>
        <div className="sb-footer">
          {me?.mode === 'demo' && <div className="sb-demo">Modo demonstração</div>}
          <InstallButton />
          <button className="sb-link sb-logout" onClick={() => void logout()} disabled={!online}><Icon.logout /><span>Sair</span></button>
        </div>
      </aside>
      {open && <div className="sb-overlay no-print" onClick={() => setOpen(false)} />}

      <div className="main">
        <header className="topbar2 no-print">
          <div className="tb-hello">
            <span className="tb-day">{todayText()}</span>
            <h2>{greeting()}, {name}! <span aria-hidden="true">👋</span></h2>
          </div>
          <form className="tb-search" onSubmit={go} role="search">
            <Icon.search />
            <input list="tb-pages" placeholder="Ir para… (ex.: pessoas, semana)" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Ir para a página" />
            <datalist id="tb-pages">{NAV.map((n) => <option key={n.to} value={n.label} />)}</datalist>
          </form>
          <div className="tb-actions">
            <NavLink to="/ocorrencias" className="tb-round" title="Faltas e sobras" aria-label="Faltas e sobras"><Icon.bell />{alerts > 0 && <i className="tb-dot" />}</NavLink>
            <NavLink to="/configuracoes" className="tb-round" title="Configurações" aria-label="Configurações"><Icon.settings /></NavLink>
            <div className="avatar">{initials}</div>
          </div>
        </header>
        <header className="mobile-bar no-print">
          <div className="avatar">{initials}</div>
          <div className="mb-hello">
            <span>{greeting()}</span>
            <strong>Olá, {name} 👋</strong>
          </div>
          <NavLink to="/ocorrencias" className="mb-round" aria-label="Faltas e sobras"><Icon.bell />{alerts > 0 && <i className="tb-dot" />}</NavLink>
          <button className="mb-round" onClick={() => setOpen(true)} aria-label="Abrir menu"><Icon.menu /></button>
        </header>
        {me?.mustChange && (
          <div className="notice notice-warn no-print" role="alert">
            <Icon.alert /> <span>Você está usando a senha padrão. <NavLink to="/configuracoes">Troque agora em Configurações → Minha senha</NavLink>.</span>
          </div>
        )}
        {me?.mode === 'demo' && (
          <div className="notice notice-demo no-print">Modo demonstração: dados fictícios, separados dos dados reais. Volte ao modo real em Configurações.</div>
        )}
        {!online && (
          <div className="notice notice-err no-print" role="alert">
            <Icon.wifiOff /> Sem conexão. Exibindo a última cópia carregada{catalogSavedAt ? ` (${fmtDateTime(catalogSavedAt)})` : ''}. Alterações estão bloqueadas.
          </div>
        )}
        <main className="content">
          <Outlet />
        </main>
      </div>

      <nav className="tabbar no-print" aria-label="Navegação rápida">
        {TABS.slice(0, 2).map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}><n.icon /><span>{n.label}</span></NavLink>
        ))}
        <NavLink to="/escala" className={({ isActive }) => `tab-fab ${isActive ? 'active' : ''}`} aria-label="Fim de semana"><Icon.plus /></NavLink>
        {TABS.slice(2).map((n) => (
          <NavLink key={n.to} to={n.to} className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}><n.icon /><span>{n.label}</span></NavLink>
        ))}
        <button className={`tab ${open ? 'active' : ''}`} onClick={() => setOpen(true)}><Icon.grid /><span>Mais</span></button>
      </nav>
    </div>
  );
}
