/**
 * Einmal-Links aus E-Mails: Passwort zurücksetzen, Team-Einladung annehmen, neue Verwaltung einrichten.
 * Diese Seiten funktionieren angemeldet und abgemeldet.
 */
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ROLE_LABEL, type InvitePreviewDTO, type Role } from '@hauslotse/shared';
import { api, fieldErrors } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { ErrorBox, Field, Loading } from '../../ui';
import { AuthLayout } from './Login';

const REASON: Record<string, string> = {
  used: 'Dieser Link wurde bereits benutzt.',
  revoked: 'Diese Einladung wurde zurückgezogen.',
  expired: 'Dieser Link ist abgelaufen. Bitte fordern Sie eine neue Einladung an.',
};

// ------------------------------------------------------------------ Passwort vergessen
export function ForgotPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/auth/forgot', { email });
      setSent(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout>
      {sent ? (
        <div className="stack" style={{ ['--gap' as string]: '16px' }}>
          <h1>E-Mail unterwegs</h1>
          <p className="muted">Falls es zu <b>{email}</b> ein Konto gibt, haben wir einen Link zum Zurücksetzen geschickt. Er ist 60 Minuten gültig.</p>
          <p className="subtle">Keine E-Mail? Bitte auch im Spam-Ordner nachsehen.</p>
          <Link to="/" className="btn btn--block">Zur Anmeldung</Link>
        </div>
      ) : (
        <form className="stack" style={{ ['--gap' as string]: '16px' }} onSubmit={submit}>
          <div>
            <h1>Passwort vergessen</h1>
            <p className="muted" style={{ marginTop: 6 }}>Wir schicken Ihnen einen Link, mit dem Sie ein neues Passwort festlegen.</p>
          </div>
          {!!error && <ErrorBox error={error} />}
          <Field label="E-Mail">{(id) => <input id={id} className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <button className="btn btn--primary btn--lg btn--block" disabled={busy}>{busy ? 'Senden …' : 'Link anfordern'}</button>
          <Link to="/" className="btn btn--ghost btn--block">Zurück zur Anmeldung</Link>
        </form>
      )}
    </AuthLayout>
  );
}

export function ResetPage() {
  const { token = '' } = useParams();
  const { refresh } = useAuth();
  const nav = useNavigate();
  const check = useQuery({ queryKey: ['reset-check', token], queryFn: () => api.get<{ valid: boolean }>(`/api/auth/reset/check?token=${encodeURIComponent(token)}`), retry: false });
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errs = fieldErrors(error);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pw !== pw2) return setError(new Error('Die beiden Passwörter stimmen nicht überein.'));
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ signedIn: boolean }>('/api/auth/reset', { token, password: pw });
      await refresh();
      nav(r.signedIn ? '/' : '/?reset=1', { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  if (check.isLoading) return <Loading />;
  return (
    <AuthLayout>
      {!check.data?.valid ? (
        <div className="stack" style={{ ['--gap' as string]: '16px' }}>
          <h1>Link ungültig</h1>
          <p className="muted">Der Link ist abgelaufen oder wurde schon benutzt. Links zum Zurücksetzen gelten 60 Minuten und nur einmal.</p>
          <Link to="/forgot" className="btn btn--primary btn--block">Neuen Link anfordern</Link>
        </div>
      ) : (
        <form className="stack" style={{ ['--gap' as string]: '16px' }} onSubmit={submit}>
          <div>
            <h1>Neues Passwort</h1>
            <p className="muted" style={{ marginTop: 6 }}>Danach werden alle anderen Geräte aus Sicherheitsgründen abgemeldet.</p>
          </div>
          {!!error && !Object.keys(errs).length && <ErrorBox error={error} />}
          <Field label="Neues Passwort" error={errs.password} hint="Mind. 10 Zeichen, Buchstaben und Zahl/Sonderzeichen">{(id) => <input id={id} className="input" type="password" autoComplete="new-password" required value={pw} onChange={(e) => setPw(e.target.value)} />}</Field>
          <Field label="Wiederholen">{(id) => <input id={id} className="input" type="password" autoComplete="new-password" required value={pw2} onChange={(e) => setPw2(e.target.value)} />}</Field>
          <button className="btn btn--primary btn--lg btn--block" disabled={busy}>{busy ? 'Speichern …' : 'Passwort speichern & anmelden'}</button>
        </form>
      )}
    </AuthLayout>
  );
}

// ------------------------------------------------------------------ Einladungen
type Kind = 'team' | 'org';
const ENDPOINTS: Record<Kind, { preview: string; accept: string; existing: string }> = {
  team: { preview: '/api/team-invites/preview', accept: '/api/team-invites/accept', existing: '/api/team-invites/accept-existing' },
  org: { preview: '/api/onboarding/preview', accept: '/api/onboarding/accept', existing: '/api/onboarding/accept-existing' },
};

export const TeamInvitePage = () => <InviteAccept kind="team" />;
export const OnboardingPage = () => <InviteAccept kind="org" />;

function InviteAccept({ kind }: { kind: Kind }) {
  const { token = '' } = useParams();
  const { session, refresh, logout } = useAuth();
  const nav = useNavigate();
  const ep = ENDPOINTS[kind];
  const pre = useQuery({
    queryKey: ['invite-preview', kind, token],
    queryFn: () => api.get<InvitePreviewDTO>(`${ep.preview}?token=${encodeURIComponent(token)}`),
    retry: false,
  });
  const [f, setF] = useState({ orgName: '', name: '', phone: '', password: '', acceptPrivacy: false });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errs = fieldErrors(error);
  const p = pre.data;
  const orgName = f.orgName || p?.orgName || '';

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await refresh();
      nav('/', { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  const acceptNew = (e: FormEvent) => {
    e.preventDefault();
    const base = { token, name: f.name, phone: f.phone || null, password: f.password, acceptPrivacy: f.acceptPrivacy };
    void run(() => api.post(ep.accept, kind === 'org' ? { ...base, orgName } : base));
  };
  const acceptExisting = () => void run(() => api.post(ep.existing, kind === 'org' ? { token, orgName } : { token }));

  if (pre.isLoading) return <Loading />;
  const title = kind === 'org' ? 'Willkommen bei Hauslotse' : `Einladung von ${p?.orgName ?? ''}`;

  let body;
  if (!p) {
    body = <><h1>Einladung nicht gefunden</h1><p className="muted">Bitte prüfen Sie, ob der Link vollständig kopiert wurde.</p><Link to="/" className="btn btn--block">Zur Startseite</Link></>;
  } else if (!p.valid) {
    body = <><h1>Einladung nicht mehr gültig</h1><p className="muted">{REASON[p.reason ?? ''] ?? 'Diese Einladung kann nicht mehr verwendet werden.'}</p><Link to="/" className="btn btn--block">Zur Startseite</Link></>;
  } else if (session && session.user.email.toLowerCase() !== p.email.toLowerCase()) {
    body = (
      <>
        <h1>{title}</h1>
        <div className="banner banner--warn"><span className="banner__icon">⚠️</span><div>Sie sind als <b>{session.user.email}</b> angemeldet – die Einladung gilt aber für <b>{p.email}</b>.</div></div>
        <button className="btn btn--primary btn--block" onClick={() => void logout()}>Abmelden und mit dem richtigen Konto fortfahren</button>
      </>
    );
  } else if (session || p.accountExists) {
    body = (
      <>
        <h1>{title}</h1>
        <Summary kind={kind} p={p} />
        {!session ? (
          <>
            <p className="muted">Zu <b>{p.email}</b> gibt es bereits ein Konto. Bitte melden Sie sich an – danach kommen Sie hierher zurück.</p>
            <Link to={`/?next=${encodeURIComponent(location.pathname)}&email=${encodeURIComponent(p.email)}`} className="btn btn--primary btn--block">Anmelden</Link>
          </>
        ) : (
          <>
            {kind === 'org' && <Field label="Name Ihrer Hausverwaltung" error={errs.orgName}>{(id) => <input id={id} className="input" required value={orgName} onChange={(e) => setF({ ...f, orgName: e.target.value })} />}</Field>}
            {!!error && <ErrorBox error={error} />}
            <button className="btn btn--primary btn--lg btn--block" disabled={busy} onClick={acceptExisting}>{busy ? 'Einen Moment …' : kind === 'org' ? 'Verwaltung anlegen' : 'Einladung annehmen'}</button>
            <p className="subtle">Sie können danach jederzeit zwischen Ihren Verwaltungen wechseln.</p>
          </>
        )}
      </>
    );
  } else {
    body = (
      <form className="stack" style={{ ['--gap' as string]: '14px' }} onSubmit={acceptNew}>
        <h1>{title}</h1>
        <Summary kind={kind} p={p} />
        {!!error && !Object.keys(errs).length && <ErrorBox error={error} />}
        {kind === 'org' && <Field label="Name Ihrer Hausverwaltung" error={errs.orgName} hint="Erscheint bei Ihren Mieter:innen und in E-Mails">{(id) => <input id={id} className="input" required value={orgName} onChange={(e) => setF({ ...f, orgName: e.target.value })} />}</Field>}
        <Field label="Ihr Name" error={errs.name}>{(id) => <input id={id} className="input" required autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
        <Field label="E-Mail" hint="Aus der Einladung – nicht änderbar">{(id) => <input id={id} className="input" value={p.email} disabled />}</Field>
        <Field label="Telefon (optional)" error={errs.phone}>{(id) => <input id={id} className="input" type="tel" autoComplete="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />}</Field>
        <Field label="Passwort" error={errs.password} hint="Mind. 10 Zeichen, Buchstaben und Zahl/Sonderzeichen">{(id) => <input id={id} className="input" type="password" required autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />}</Field>
        <label className="row" style={{ alignItems: 'flex-start', gap: 10 }}>
          <input type="checkbox" checked={f.acceptPrivacy} onChange={(e) => setF({ ...f, acceptPrivacy: e.target.checked })} required />
          <span className="subtle">
            {kind === 'org'
              ? 'Ich akzeptiere die Nutzungsbedingungen und den Auftragsverarbeitungsvertrag (AVV) im Namen meiner Hausverwaltung.'
              : 'Ich habe die Datenschutzhinweise gelesen.'}
          </span>
        </label>
        {errs.acceptPrivacy && <span className="field__error">{errs.acceptPrivacy}</span>}
        <button className="btn btn--primary btn--lg btn--block" disabled={busy}>{busy ? 'Einen Moment …' : kind === 'org' ? 'Konto & Verwaltung anlegen' : 'Konto anlegen'}</button>
      </form>
    );
  }
  return (
    <AuthLayout>
      <div className="stack" style={{ ['--gap' as string]: '16px' }}>{body}</div>
    </AuthLayout>
  );
}

function Summary({ kind, p }: { kind: Kind; p: InvitePreviewDTO }) {
  return (
    <div className="card card--flat" style={{ background: 'var(--surface-2)' }}>
      {kind === 'org' ? (
        <p className="muted">Sie wurden eingeladen, <b>{p.orgName}</b> auf Hauslotse einzurichten. Sie werden Administrator:in und können danach Häuser importieren und Ihr Team einladen.</p>
      ) : (
        <p className="muted">Sie wurden ins Team von <b>{p.orgName}</b> eingeladen{p.role ? <> als <b>{ROLE_LABEL[p.role as Role] ?? p.role}</b></> : null}.</p>
      )}
    </div>
  );
}
