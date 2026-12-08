import { useState } from 'react';
import { useApp } from '../state';
import { LogoMark } from '../components/Logo';

/** Login minimalista: marca, dois campos e um botão. */
export function LoginPage() {
  const { login, online } = useApp();
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const [show, setShow] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <main className="lg">
      <form className="lg-box" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null);
        try { await login(u, p); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
      }}>
        <LogoMark size={52} />
        <h1>Entrar no EscalaBus</h1>
        <p className="lg-sub">Escalas de motoristas e cobradores</p>
        {!online && <p className="lg-msg">Sem conexão. É preciso estar online para entrar.</p>}
        <label className="lg-field">
          <span>Usuário</span>
          <input value={u} onChange={(e) => setU(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus />
        </label>
        <label className="lg-field">
          <span>Senha</span>
          <span className="lg-pw">
            <input type={show ? 'text' : 'password'} value={p} onChange={(e) => setP(e.target.value)} autoComplete="current-password" required />
            <button type="button" onClick={() => setShow((v) => !v)} aria-label={show ? 'Ocultar senha' : 'Mostrar senha'}>{show ? 'Ocultar' : 'Mostrar'}</button>
          </span>
        </label>
        {err && <p className="lg-msg">{err}</p>}
        <button className="lg-btn" disabled={busy || !online}>{busy ? 'Entrando…' : 'Entrar'}</button>
        <p className="lg-foot">Acesso restrito · peça seu login ao administrador</p>
      </form>
    </main>
  );
}
