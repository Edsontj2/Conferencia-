import { useState } from 'react';
import { useApp } from '../state';
import { LogoMark } from '../components/Logo';

const I = {
  user: <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21c1-4 4-6 8-6s7 2 8 6" /></svg>,
  lock: <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" /><circle cx="12" cy="15.5" r="1.2" /></svg>,
  eye: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>,
  eyeOff: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18" /><path d="M10.6 5.6A10 10 0 0 1 12 5.5c6.4 0 10 6.5 10 6.5a17 17 0 0 1-3.2 3.9M6.6 6.7C3.7 8.5 2 12 2 12s3.6 6.5 10 6.5c1.6 0 3-.4 4.2-1" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>,
  arrow: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>,
};

/** Login: fundo azul suave com vidro; no computador, painel de boas-vindas à esquerda. */
export function LoginPage() {
  const { login, online } = useApp();
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const [show, setShow] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [hint, setHint] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <main className="lg">
      <span className="lg-orb lg-orb-a" aria-hidden="true" />
      <span className="lg-orb lg-orb-b" aria-hidden="true" />
      <span className="lg-orb lg-orb-c" aria-hidden="true" />
      <span className="lg-orb lg-orb-d" aria-hidden="true" />

      <div className="lg-card">
        <aside className="lg-hero" aria-hidden="true">
          <span className="lg-ball lg-ball-1" /><span className="lg-ball lg-ball-2" /><span className="lg-ball lg-ball-3" />
          <div className="lg-hero-txt">
            <strong>BEM-VINDO</strong>
            <span>EscalaBus</span>
            <p>Escalas da semana e do fim de semana, faltas e sobras, horas de trabalho e o app do funcionário num só lugar.</p>
          </div>
        </aside>

        <form className="lg-form" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true); setErr(null);
          try { await login(u, p); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
        }}>
          <div className="lg-logo"><LogoMark size={56} /></div>
          <h1>Bem-vindo de volta</h1>
          <p className="lg-sub">Entre para montar e acompanhar as escalas</p>
          {!online && <p className="lg-msg">Sem conexão. É preciso estar online para entrar.</p>}

          <label className="lg-in">
            <span className="lg-ic">{I.user}</span>
            <input value={u} onChange={(e) => setU(e.target.value)} placeholder="Usuário" aria-label="Usuário"
              autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus />
          </label>
          <label className="lg-in">
            <span className="lg-ic">{I.lock}</span>
            <input type={show ? 'text' : 'password'} value={p} onChange={(e) => setP(e.target.value)} placeholder="Senha" aria-label="Senha"
              autoComplete="current-password" required />
            <button type="button" className="lg-eye" onClick={() => setShow((v) => !v)} aria-label={show ? 'Ocultar senha' : 'Mostrar senha'}>
              {show ? I.eyeOff : I.eye}
            </button>
          </label>
          <button type="button" className="lg-link" onClick={() => setHint((v) => !v)}>Esqueceu a senha?</button>
          {hint && <p className="lg-hint">Peça ao administrador para redefinir sua senha em Configurações → Usuários e acessos.</p>}
          {err && <p className="lg-msg">{err}</p>}

          <button className="lg-btn" disabled={busy || !online}>
            <span>{busy ? 'Entrando…' : 'Entrar'}</span>
            <span className="lg-btn-ic">{I.arrow}</span>
          </button>
          <p className="lg-foot">Acesso restrito · peça seu login ao administrador</p>
        </form>
      </div>
    </main>
  );
}
