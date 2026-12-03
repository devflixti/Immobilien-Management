import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, fieldErrors } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useQueryClient } from '@tanstack/react-query';
import { ErrorBox, Field } from '../../ui';
import { AuthLayout } from './Login';

interface Preview { organization: string; building: string; address: string; unit: string; valid: boolean; reason: string | null }

const REASON: Record<string, string> = {
  used: 'Dieser Code wurde bereits verwendet.',
  revoked: 'Dieser Code wurde von der Verwaltung zurückgezogen.',
  expired: 'Dieser Code ist abgelaufen. Bitte bei der Verwaltung einen neuen anfordern.',
};

/** Einladung einlösen: Code (aus Brief/QR) → Vorschau „Wohnung X, Haus Y“ → Konto anlegen. */
export function JoinPage() {
  const params = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { me, refresh } = useAuth();
  const [code, setCode] = useState(params.code ?? '');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ name: '', email: '', phone: '', password: '', acceptPrivacy: false });
  const errs = fieldErrors(error);

  async function check(c = code) {
    setError(null);
    setBusy(true);
    try {
      setPreview(await api.get<Preview>(`/api/invites/preview?code=${encodeURIComponent(c)}`));
    } catch (e) {
      setPreview(null);
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (params.code) void check(params.code);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.code]);

  async function redeem(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (me) await api.post('/api/invites/redeem-existing', { code });
      else await api.post('/api/invites/redeem', { ...f, code, phone: f.phone || null });
      qc.clear();
      await refresh();
      nav('/', { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const body = (
    <div className="stack" style={{ ['--gap' as string]: '16px' }}>
      <div>
        <h1>Willkommen!</h1>
        <p className="muted" style={{ marginTop: 6 }}>Geben Sie den Zugangscode aus dem Schreiben Ihrer Hausverwaltung ein.</p>
      </div>
      {!preview && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void check(); }}>
          <Field label="Zugangscode" hint="Groß-/Kleinschreibung und Leerzeichen sind egal">
            {(id) => <input id={id} className="input mono" style={{ fontSize: 20, letterSpacing: '0.08em', textAlign: 'center' }} placeholder="ABCD-EFGH-JKLM" value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="characters" autoComplete="one-time-code" required />}
          </Field>
          {!!error && <ErrorBox error={error} />}
          <button className="btn btn--primary btn--lg btn--block" disabled={busy || code.length < 8}>Code prüfen</button>
          {!me && <p className="subtle" style={{ textAlign: 'center' }}>Schon ein Konto? <Link to="/login">Anmelden</Link></p>}
        </form>
      )}
      {preview && !preview.valid && (
        <>
          <div className="banner banner--warn"><span className="banner__icon">⚠️</span><div>{REASON[preview.reason ?? ''] ?? 'Code ungültig.'}</div></div>
          <button className="btn" onClick={() => setPreview(null)}>Anderen Code eingeben</button>
        </>
      )}
      {preview?.valid && (
        <form className="stack" style={{ ['--gap' as string]: '14px' }} onSubmit={redeem}>
          <div className="card card--accent">
            <div className="subtle">{preview.organization}</div>
            <h2 style={{ marginTop: 4 }}>{preview.unit}</h2>
            <div className="muted">{preview.building} · {preview.address}</div>
          </div>
          {!!error && !Object.keys(errs).length && (
            <ErrorBox error={error} />
          )}
          {error instanceof ApiError && error.code === 'email_exists' && <Link className="btn" to="/login">Zum Login</Link>}
          {me ? (
            <p className="muted">Sie sind als <b>{me.user.name}</b> angemeldet. Die Wohnung wird Ihrem Konto hinzugefügt.</p>
          ) : (
            <>
              <Field label="Ihr Name" error={errs.name}>{(id) => <input id={id} className="input" autoComplete="name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
              <Field label="E-Mail" error={errs.email} hint="Für Anmeldung und Benachrichtigungen">{(id) => <input id={id} className="input" type="email" autoComplete="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />}</Field>
              <Field label="Telefon (optional)" error={errs.phone} hint="Damit Handwerker Termine abstimmen können">{(id) => <input id={id} className="input" type="tel" autoComplete="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />}</Field>
              <Field label="Passwort" error={errs.password} hint="Mind. 10 Zeichen, Buchstaben und Zahl/Sonderzeichen">{(id) => <input id={id} className="input" type="password" autoComplete="new-password" required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />}</Field>
              <label className="check">
                <input type="checkbox" checked={f.acceptPrivacy} onChange={(e) => setF({ ...f, acceptPrivacy: e.target.checked })} required />
                <span className="subtle">Ich habe die Datenschutzhinweise gelesen. Meine Meldungen sieht nur die Hausverwaltung; öffentlich gemachte Schäden erscheinen für Nachbarn ohne meinen Namen.</span>
              </label>
              {errs.acceptPrivacy && <span className="field__error">{errs.acceptPrivacy}</span>}
            </>
          )}
          <button className="btn btn--accent btn--lg btn--block" disabled={busy}>{busy ? 'Moment …' : me ? 'Wohnung hinzufügen' : 'Konto erstellen'}</button>
        </form>
      )}
    </div>
  );
  return me ? <div className="page page--narrow">{body}</div> : <AuthLayout>{body}</AuthLayout>;
}
