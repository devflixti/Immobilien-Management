import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { ErrorBox, Field } from '../../ui';

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      <aside className="auth__art">
        <div className="brand" style={{ color: '#fff', padding: 0 }}>
          <img src="/icon.svg" alt="" style={{ filter: 'invert(1)' }} /> Hauslotse
        </div>
        <div>
          <h1>Das Haus meldet sich. Die Verwaltung weiß Bescheid.</h1>
          <p>Schäden mit Foto melden, bekannte Probleme im Haus sehen, Handwerkertermine bündeln – und jedes Haus als digitaler Zwilling.</p>
          <div className="auth__features">
            <div className="auth__feature"><span>📸</span><div><b>In 30 Sekunden gemeldet</b>Foto, Ort, fertig. Status live verfolgen.</div></div>
            <div className="auth__feature"><span>🤝</span><div><b>Gemeinsam statt doppelt</b>„Betrifft mich auch“ statt zehn gleicher Anrufe.</div></div>
            <div className="auth__feature"><span>🧰</span><div><b>Sammeltermine</b>Ein Handwerker, ein Termin, alle Schäden im Haus.</div></div>
            <div className="auth__feature"><span>🔒</span><div><b>Datenschutz eingebaut</b>Ihre Daten sieht nur Ihre Verwaltung. Fotos ohne Standortdaten.</div></div>
          </div>
        </div>
        <svg className="auth__houses" viewBox="0 0 400 200" fill="none" stroke="#fff" strokeWidth="2">
          <path d="M10 190V90l50-40 50 40v100M110 190V60l60-45 60 45v130M230 190V110l45-35 45 35v80M320 190V80l35-28 35 28v110M0 190h400" />
        </svg>
      </aside>
      <main className="auth__form">
        <div className="auth__box">{children}</div>
      </main>
    </div>
  );
}

export function LoginPage() {
  const { refresh } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [sso, setSso] = useState(false);
  const setup = useQuery({ queryKey: ['setup'], queryFn: () => api.get<{ needed: boolean }>('/api/setup') });
  const ssoCode = params.get('sso');
  const ssoMsg = useQuery({
    queryKey: ['sso-messages'],
    queryFn: () => api.get<Record<string, string>>('/api/auth/sso/messages'),
    enabled: !!ssoCode,
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/auth/login', { email, password });
      await refresh();
      nav(next, { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (sso) return <AuthLayout><SsoLogin initialEmail={email} next={next} onBack={() => setSso(false)} /></AuthLayout>;

  return (
    <AuthLayout>
      <form className="stack" style={{ ['--gap' as string]: '16px' }} onSubmit={submit}>
        <div>
          <h1>Anmelden</h1>
          <p className="muted" style={{ marginTop: 6 }}>Willkommen zurück.</p>
        </div>
        {setup.data?.needed && (
          <div className="banner"><span className="banner__icon">✨</span><div>Noch keine Verwaltung eingerichtet. <Link to="/setup"><b>Jetzt einrichten →</b></Link></div></div>
        )}
        {ssoCode && (
          <div className="banner banner--warn"><span className="banner__icon">🔑</span><div>{ssoMsg.data?.[ssoCode] ?? 'Die Anmeldung mit dem Firmenkonto hat nicht geklappt.'}</div></div>
        )}
        {params.get('reset') && <div className="banner banner--ok"><span className="banner__icon">✓</span><div>Passwort geändert. Bitte melden Sie sich an.</div></div>}
        {!!error && <ErrorBox error={error} />}
        <Field label="E-Mail">{(id) => <input id={id} className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label="Passwort">{(id) => <input id={id} className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        <div style={{ marginTop: -8, textAlign: 'right' }}><Link to="/forgot" className="subtle">Passwort vergessen?</Link></div>
        <button className="btn btn--primary btn--lg btn--block" disabled={busy}>{busy ? 'Anmelden …' : 'Anmelden'}</button>
        <button type="button" className="btn btn--block" onClick={() => setSso(true)}>🏢 Mit Firmenkonto anmelden (SSO)</button>
        <hr className="sep" />
        <div className="card card--flat" style={{ background: 'var(--surface-2)' }}>
          <h3>Neu hier und Mieter:in?</h3>
          <p className="subtle" style={{ marginTop: 4 }}>Sie haben von Ihrer Hausverwaltung einen Brief mit Zugangscode oder QR-Code bekommen.</p>
          <Link to="/join" className="btn btn--block" style={{ marginTop: 12 }}>Zugangscode eingeben</Link>
        </div>
      </form>
    </AuthLayout>
  );
}

/** Nur interne Pfade als Ziel nach dem Login (kein Open Redirect) */
export function safeNext(v: string | null) {
  return v && /^\/(?!\/)[\w\-/?=&.%]*$/.test(v) ? v : '/';
}

/** SSO: E-Mail eingeben → passende Verwaltung(en) finden → zum Identitätsanbieter */
function SsoLogin({ initialEmail, next, onBack }: { initialEmail: string; next: string; onBack: () => void }) {
  const [email, setEmail] = useState(initialEmail);
  const [orgs, setOrgs] = useState<Array<{ orgId: string; orgName: string; label: string }> | null>(null);
  const [error, setError] = useState<unknown>(null);
  const start = (orgId: string) => {
    window.location.href = `/api/auth/sso/start?org=${orgId}&returnTo=${encodeURIComponent(next)}`;
  };
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await api.get<Array<{ orgId: string; orgName: string; label: string }>>(`/api/auth/sso/discover?email=${encodeURIComponent(email)}`);
      if (r.length === 1) return start(r[0]!.orgId);
      setOrgs(r);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <form className="stack" style={{ ['--gap' as string]: '16px' }} onSubmit={submit}>
      <div>
        <h1>Mit Firmenkonto anmelden</h1>
        <p className="muted" style={{ marginTop: 6 }}>Für Mitarbeiter:innen von Hausverwaltungen, die Microsoft 365, Google Workspace oder einen anderen Anmeldedienst nutzen.</p>
      </div>
      {!!error && <ErrorBox error={error} />}
      <Field label="Firmen-E-Mail">{(id) => <input id={id} className="input" type="email" autoComplete="username" required value={email} onChange={(e) => { setEmail(e.target.value); setOrgs(null); }} />}</Field>
      {orgs && orgs.length === 0 && (
        <div className="banner banner--warn"><span className="banner__icon">ℹ️</span><div>Für diese E-Mail-Domain ist keine Firmenanmeldung eingerichtet. Bitte mit Passwort anmelden.</div></div>
      )}
      {orgs && orgs.length > 1 && (
        <div className="list">
          {orgs.map((o) => (
            <button key={o.orgId} type="button" className="list__item" style={{ width: '100%', border: 0, background: 'var(--surface-2)', borderRadius: 12, cursor: 'pointer', textAlign: 'left' }} onClick={() => start(o.orgId)}>
              <div className="list__icon">🏢</div>
              <div className="grow"><div className="list__title">{o.orgName}</div><div className="list__meta">{o.label}</div></div>
              <span>→</span>
            </button>
          ))}
        </div>
      )}
      <button className="btn btn--primary btn--lg btn--block">Weiter</button>
      <button type="button" className="btn btn--ghost btn--block" onClick={onBack}>Zurück zur Passwort-Anmeldung</button>
    </form>
  );
}
