import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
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
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const setup = useQuery({ queryKey: ['setup'], queryFn: () => api.get<{ needed: boolean }>('/api/setup') });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/auth/login', { email, password });
      await refresh();
      nav('/', { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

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
        {!!error && <ErrorBox error={error} />}
        <Field label="E-Mail">{(id) => <input id={id} className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label="Passwort">{(id) => <input id={id} className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        <button className="btn btn--primary btn--lg btn--block" disabled={busy}>{busy ? 'Anmelden …' : 'Anmelden'}</button>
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
