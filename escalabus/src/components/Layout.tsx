import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useApp } from '../state';
import { InstallButton } from './InstallButton';
import { Icon } from './Icons';
import { Logo } from './Logo';
import { NotificationBell } from './Notifications';
import { AssistantChat } from './AssistantPanel';
import { fmtDateTime } from './ui';
import { blankPerson, PersonForm } from '../pages/Pessoas';
import { BusForm, LineForm } from '../pages/Linhas';
import { blankService, ServiceForm } from '../pages/Servicos';
import { OccurrenceForm } from '../pages/Ocorrencias';

interface NavItem { to: string; label: string; icon: () => ReactNode; end?: boolean; group?: string }
const NAV: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: Icon.home, end: true, group: 'Escalas' },
  { to: '/semana', label: 'Escala da semana', icon: Icon.calendar, group: 'Escalas' },
  { to: '/escala', label: 'Fim de semana', icon: Icon.weekend, group: 'Escalas' },
  { to: '/ocorrencias', label: 'Faltas e sobras', icon: Icon.swap, group: 'Escalas' },
  { to: '/importadas', label: 'Escalas importadas', icon: Icon.upload, group: 'Escalas' },
  { to: '/pessoas', label: 'Pessoas', icon: Icon.people, group: 'Cadastros' },
  { to: '/linhas', label: 'Linhas', icon: Icon.route, group: 'Cadastros' },
  { to: '/onibus', label: 'Ônibus', icon: Icon.bus, group: 'Cadastros' },
  { to: '/servicos', label: 'Serviços', icon: Icon.clock, group: 'Cadastros' },
  { to: '/relatorio', label: 'Relatórios', icon: Icon.chart, group: 'Sistema' },
  { to: '/historico', label: 'Histórico', icon: Icon.history, group: 'Sistema' },
  { to: '/configuracoes', label: 'Configurações', icon: Icon.settings, group: 'Sistema' },
];
const GROUPS = ['Escalas', 'Cadastros', 'Sistema'];

const TABS: NavItem[] = [
  { to: '/', label: 'Início', icon: Icon.home, end: true },
  { to: '/semana', label: 'Semana', icon: Icon.calendar },
  { to: '/pessoas', label: 'Pessoas', icon: Icon.people },
];

type AddKind = 'motorista' | 'cobrador' | 'ausencia' | 'sobra' | 'linha' | 'onibus' | 'servico';
const ADD: { k: AddKind; label: string; hint: string; icon: () => ReactNode; tone: string }[] = [
  { k: 'motorista', label: 'Motorista', hint: 'Nova pessoa', icon: Icon.people, tone: 'blue' },
  { k: 'cobrador', label: 'Cobrador(a)', hint: 'Nova pessoa', icon: Icon.people, tone: 'amber' },
  { k: 'ausencia', label: 'Falta / ausência', hint: 'Não trabalha no dia', icon: Icon.alert, tone: 'pink' },
  { k: 'sobra', label: 'Sobra', hint: 'Dobra um dia, folga outro', icon: Icon.swap, tone: 'violet' },
  { k: 'linha', label: 'Linha', hint: 'Nova linha', icon: Icon.route, tone: 'green' },
  { k: 'onibus', label: 'Ônibus', hint: 'Novo carro', icon: Icon.bus, tone: 'cyan' },
  { k: 'servico', label: 'Serviço', hint: 'Novo horário', icon: Icon.clock, tone: 'blue' },
];

const SB_AUTO = 'escalabus-sidebar-auto';

const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'; };
const todayText = () => new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });

export function Layout() {
  const { me, online, logout, catalogSavedAt, reloadCatalog } = useApp();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [add, setAdd] = useState(false);
  const [more, setMore] = useState(false);
  const [form, setForm] = useState<AddKind | null>(null);
  const closeForm = () => setForm(null);
  const saved = async () => { setForm(null); await reloadCatalog(); window.dispatchEvent(new Event('escalabus:changed')); };
  const [auto, setAuto] = useState(() => { try { return localStorage.getItem(SB_AUTO) === '1'; } catch { return false; } });
  const toggleAuto = () => setAuto((v) => { try { localStorage.setItem(SB_AUTO, v ? '0' : '1'); } catch { /* sem armazenamento */ } return !v; });
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => { setOpen(false); setAdd(false); setMore(false); }, [loc.pathname, loc.search]);
  const initials = (me?.username ?? '?').slice(0, 2).toUpperCase();
  const name = me?.username ? me.username.charAt(0).toUpperCase() + me.username.slice(1) : '';
  const go = (e: FormEvent) => {
    e.preventDefault();
    const t = q.trim().toLowerCase();
    const hit = t && NAV.find((n) => n.label.toLowerCase().includes(t));
    if (hit) { nav(hit.to); setQ(''); }
  };

  return (
    <div className={`app ${auto ? 'sb-auto' : ''}`}>
      <aside className={`sidebar nv no-print ${open ? 'open' : ''}`} aria-label="Menu principal">
        <div className="nv-brand">
          <Logo size={28} />
          <button className="sb-close" onClick={() => setOpen(false)} aria-label="Fechar menu"><Icon.close /></button>
        </div>
        <nav className="nv-nav">
          {GROUPS.map((g) => (
            <div key={g} className="nv-group">
              <div className="nv-title"><span>{g}</span></div>
              {NAV.filter((n) => n.group === g).map((n) => (
                <NavLink key={n.to} to={n.to} end={n.end} title={n.label} className={({ isActive }) => `nv-link ${isActive ? 'active' : ''}`}>
                  <span className="nv-ico"><n.icon /></span><span className="nv-label">{n.label}</span>
                </NavLink>
              ))}
              {g === 'Sistema' && (
                <a className="nv-link" href="/manual/index.html" target="_blank" rel="noopener" title="Manual">
                  <span className="nv-ico"><Icon.book /></span><span className="nv-label">Manual</span>
                </a>
              )}
            </div>
          ))}
        </nav>
        <div className="nv-foot">
          {me?.mode === 'demo' && <div className="nv-demo">Modo demonstração</div>}
          <InstallButton />
          <button className={`nv-toggle ${auto ? 'on' : ''}`} onClick={(e) => { toggleAuto(); e.currentTarget.blur(); }} role="switch" aria-checked={auto} title="Recolher a barra automaticamente (abre ao passar o mouse)">
            <span className="nv-ico"><Icon.chevronLeft /></span><span className="nv-label">Recolher menu</span><i className="nv-switch" aria-hidden="true" />
          </button>
          <div className="nv-me">
            <div className="avatar">{initials}</div>
            <div className="nv-me-text"><strong>{name}</strong><span>{me?.isAdmin ? 'Administrador' : 'Operador'}</span></div>
            <button className="nv-out" onClick={() => void logout()} disabled={!online} title="Sair" aria-label="Sair"><Icon.logout /></button>
          </div>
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
            <button className="tb-round tb-add" onClick={() => setAdd(true)} title="Cadastrar" aria-label="Cadastrar"><Icon.plus /></button>
            <NotificationBell className="tb-round" />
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
          <NotificationBell className="mb-round" primary />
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
        <AssistantChat />
      </div>

      <nav className="tabbar no-print" aria-label="Navegação rápida">
        {TABS.slice(0, 2).map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}><n.icon /><span>{n.label}</span></NavLink>
        ))}
        <button className={`tab-fab ${add ? 'active' : ''}`} onClick={() => setAdd(true)} aria-label="Cadastrar"><Icon.plus /></button>
        {TABS.slice(2).map((n) => (
          <NavLink key={n.to} to={n.to} className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}><n.icon /><span>{n.label}</span></NavLink>
        ))}
        <button className={`tab ${more ? 'active' : ''}`} onClick={() => setMore(true)}><Icon.grid /><span>Mais</span></button>
      </nav>
      {add && (
        <div className="sheet-backdrop no-print" onClick={() => setAdd(false)}>
          <div className="add-sheet" role="dialog" aria-label="Cadastrar" onClick={(e) => e.stopPropagation()}>
            <div className="add-grab" />
            <h3>Cadastrar</h3>
            <div className="add-grid">
              {ADD.map((a) => (
                <button key={a.k} className={`add-item tone-${a.tone}`} disabled={!online} onClick={() => { setAdd(false); setForm(a.k); }}>
                  <span className="stat-icon"><a.icon /></span>
                  <span><b>{a.label}</b><small>{a.hint}</small></span>
                </button>
              ))}
            </div>
            <button className="btn btn-block" onClick={() => setAdd(false)}>Fechar</button>
          </div>
        </div>
      )}
      {more && (
        <div className="sheet-backdrop no-print" onClick={() => setMore(false)}>
          <div className="add-sheet" role="dialog" aria-label="Todas as páginas" onClick={(e) => e.stopPropagation()}>
            <div className="add-grab" />
            <div className="more-user">
              <div className="avatar">{initials}</div>
              <span><b>{name}</b><small>{me?.isAdmin ? 'Administrador' : 'Operador'}</small></span>
            </div>
            <div className="more-grid">
              {NAV.map((n) => (
                <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `more-item ${isActive ? 'active' : ''}`}><n.icon /><span>{n.label}</span></NavLink>
              ))}
              <a className="more-item" href="/manual/index.html" target="_blank" rel="noopener"><Icon.report /><span>Manual</span></a>
            </div>
            <InstallButton />
            <button className="btn btn-block btn-danger-ghost" onClick={() => void logout()} disabled={!online}><Icon.logout /> Sair</button>
          </div>
        </div>
      )}
      {(form === 'motorista' || form === 'cobrador') && <PersonForm initial={{ ...blankPerson, role: form }} used={false} onClose={closeForm} onSaved={saved} />}
      {(form === 'ausencia' || form === 'sobra') && <OccurrenceForm initialKind={form} onClose={closeForm} onSaved={saved} />}
      {form === 'linha' && <LineForm initial={{ code: '', description: '', active: true }} onClose={closeForm} onSaved={saved} />}
      {form === 'onibus' && <BusForm initial={{ fleetNumber: '', plate: '', active: true }} onClose={closeForm} onSaved={saved} />}
      {form === 'servico' && <ServiceForm initial={blankService} onClose={closeForm} onSaved={saved} />}
    </div>
  );
}
