import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { APPT_CHANNEL_LABEL, ROLE_LABEL, type ApptChannel } from '@hauslotse/shared';
import { api, fieldErrors } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Field, useToast } from '../../ui';
import { OrgSwitcher } from '../../App';

export function ProfilePage() {
  const { me, session, refresh, logout, staff } = useAuth();
  const user = session!.user;
  const toast = useToast();
  const [name, setName] = useState(user.name);
  const [phone, setPhone] = useState(user.phone ?? '');
  const [pw, setPw] = useState({ current: '', next: '' });
  const [pwErr, setPwErr] = useState<unknown>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api.patch('/api/me', { name, phone: phone || null });
      await refresh();
      toast('Gespeichert');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }
  async function changePw(e: FormEvent) {
    e.preventDefault();
    setPwErr(null);
    try {
      await api.post('/api/auth/password', pw);
      await refresh();
      setPw({ current: '', next: '' });
      toast('Passwort geändert – andere Geräte wurden abgemeldet');
    } catch (err) {
      setPwErr(err);
      toast((err as Error).message, 'error');
    }
  }
  const pe = fieldErrors(pwErr);

  return (
    <div className="page page--narrow stack" style={{ ['--gap' as string]: '18px' }}>
      <div>
        <h1>Profil</h1>
        <p className="muted" style={{ marginTop: 6 }}>{me ? `${me.organization.name} · ${ROLE_LABEL[me.role]}` : 'Betreiber:in'}</p>
      </div>
      {session!.organizations.length + (session!.isOperator ? 1 : 0) > 1 && (
        <div className="card stack">
          <h3>Verwaltung wechseln</h3>
          <p className="subtle">Sie haben Zugang zu mehreren Verwaltungen. Daten werden dabei strikt getrennt neu geladen.</p>
          <OrgSwitcher compact />
        </div>
      )}
      {me && !staff && me.tenancies.length > 0 && (
        <div className="card">
          <h3>Meine Wohnungen</h3>
          <div className="list" style={{ marginTop: 6 }}>
            {me.tenancies.map((t) => (
              <Link key={t.id} to={`/house/${t.buildingId}`} className="list__item">
                <div className="list__icon">🏠</div>
                <div className="grow"><div className="list__title">{t.unitLabel} · {t.buildingName}</div><div className="list__meta">{t.address}</div></div>
                <span className="subtle">3D →</span>
              </Link>
            ))}
          </div>
          <Link to="/join" className="btn btn--sm" style={{ marginTop: 10 }}>Weitere Wohnung per Code hinzufügen</Link>
        </div>
      )}
      <form className="card stack" onSubmit={save}>
        <h3>Kontaktdaten</h3>
        <Field label="Name">{(id) => <input id={id} className="input" value={name} onChange={(e) => setName(e.target.value)} required />}</Field>
        <Field label="Telefon" hint={staff ? undefined : 'Für Terminabsprachen mit Handwerkern – nur die Verwaltung sieht die Nummer'}>{(id) => <input id={id} className="input" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />}</Field>
        <div className="subtle">E-Mail: {user.email}</div>
        <div><button className="btn btn--primary">Speichern</button></div>
      </form>
      <div className="card stack">
        <h3>{staff ? 'Benachrichtigungen per E-Mail' : 'E-Mails zu meinen Meldungen'}</h3>
        <label className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
          <input
            type="checkbox"
            checked={user.emailNotifications}
            onChange={async (e) => {
              try {
                await api.patch('/api/me', { emailNotifications: e.target.checked });
                await refresh();
                toast(e.target.checked ? 'E-Mails aktiviert' : 'E-Mails deaktiviert');
              } catch (err) {
                toast((err as Error).message, 'error');
              }
            }}
          />
          <span>
            {staff ? 'E-Mail bei neuen Meldungen, Notfällen, Antworten und Terminabsagen' : 'E-Mail, wenn sich bei meinen Meldungen etwas tut oder die Verwaltung antwortet'}
            <span className="subtle" style={{ display: 'block' }}>Die Glocke in der App zeigt alles weiterhin an.</span>
          </span>
        </label>
      </div>
      {me && !staff && <ApptChannelCard />}
      <form className="card stack" onSubmit={changePw}>
        <h3>Passwort ändern</h3>
        <Field label="Aktuelles Passwort">{(id) => <input id={id} className="input" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} required />}</Field>
        <Field label="Neues Passwort" error={pe.next} hint="Mind. 10 Zeichen">{(id) => <input id={id} className="input" type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} required />}</Field>
        <div><button className="btn">Passwort ändern</button></div>
      </form>
      <div className="card stack">
        <h3>Datenschutz</h3>
        <p className="subtle">Sie können jederzeit alle über Sie gespeicherten Daten herunterladen (DSGVO Art. 15 & 20).</p>
        <div className="row row--wrap">
          <a className="btn" href="/api/me/export" download>Meine Daten exportieren</a>
        </div>
      </div>
      <button className="btn btn--danger btn--block" onClick={() => void logout()}>Abmelden</button>
    </div>
  );
}

// ------------------------------------------------------------------ Termine: Kanalwahl
function ApptChannelCard() {
  const { me, refresh } = useAuth();
  const toast = useToast();
  const user = me!.user;
  const smsPossible = me!.features.sms && me!.organization.smsEnabled;
  const [step, setStep] = useState<'idle' | 'phone' | 'code'>('idle');
  const [phone, setPhone] = useState(user.phone ?? '');
  const [masked, setMasked] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  async function choose(c: ApptChannel) {
    if (c === 'sms' && !user.smsPhone) { setStep('phone'); return; }
    try {
      await api.patch('/api/me', { apptChannel: c });
      await refresh();
      toast(`Termine kommen jetzt ${c === 'none' ? 'nur ins Portal' : `per ${APPT_CHANNEL_LABEL[c]}`}`);
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }
  async function sendCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.post<{ phone: string }>('/api/me/sms/start', { phone });
      setMasked(r.phone);
      setStep('code');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  async function confirm(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/api/me/sms/confirm', { code });
      await refresh();
      setStep('idle');
      setCode('');
      toast('Nummer bestätigt – Termine kommen jetzt per SMS');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  const options: Array<{ c: ApptChannel; title: string; hint: string; show: boolean }> = [
    { c: 'email', title: 'E-Mail', hint: `an ${user.email} – mit Kalendereintrag zum Antippen`, show: true },
    { c: 'sms', title: 'SMS', hint: user.smsPhone ? `an ${user.smsPhone.slice(0, 3)} ${user.smsPhone.slice(3, 6)} •••• ${user.smsPhone.slice(-3)}` : 'kurze Nachricht aufs Handy, Nummer wird einmal bestätigt', show: smsPossible || user.apptChannel === 'sms' },
    { c: 'none', title: 'Nur im Portal', hint: 'keine Nachrichten – Sie sehen Termine unter „Termine“ und an der Glocke', show: true },
  ];
  return (
    <div className="card stack">
      <div>
        <h3>Wie möchten Sie über Termine informiert werden?</h3>
        <p className="subtle" style={{ marginTop: 4 }}>Terminanfragen, Änderungen und eine Erinnerung am Vortag. Antworten („Passt / Passt nicht“) geht mit einem Klick – ohne Passwort.</p>
      </div>
      <div className="stack" role="radiogroup" aria-label="Benachrichtigung über Termine" style={{ ['--gap' as string]: '8px' }}>
        {options.filter((o) => o.show).map((o) => (
          <label key={o.c} className="checklist__row" style={{ border: `1px solid ${user.apptChannel === o.c ? 'var(--accent)' : 'var(--line-strong)'}`, borderRadius: 12, background: user.apptChannel === o.c ? 'var(--accent-soft)' : undefined }}>
            <input type="radio" name="apptChannel" checked={user.apptChannel === o.c} onChange={() => void choose(o.c)} />
            <span className="grow"><b>{o.title}</b><span className="subtle" style={{ display: 'block' }}>{o.hint}</span></span>
          </label>
        ))}
      </div>
      {step === 'phone' && (
        <form className="stack" onSubmit={sendCode} style={{ ['--gap' as string]: '8px' }}>
          <Field label="Handynummer" hint="Wir schicken einen 6-stelligen Code. Die Nummer sieht nur das System, nicht die Hausverwaltung.">{(id) => (
            <input id={id} className="input" type="tel" inputMode="tel" autoComplete="tel" placeholder="0170 1234567" value={phone} onChange={(e) => setPhone(e.target.value)} required />
          )}</Field>
          <div className="row"><button className="btn btn--primary" disabled={busy}>Code senden</button><button type="button" className="btn btn--ghost" onClick={() => setStep('idle')}>Abbrechen</button></div>
        </form>
      )}
      {step === 'code' && (
        <form className="stack" onSubmit={confirm} style={{ ['--gap' as string]: '8px' }}>
          <Field label={`Code aus der SMS an ${masked}`}>{(id) => (
            <input id={id} className="input mono" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} placeholder="123456" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required />
          )}</Field>
          <div className="row row--wrap"><button className="btn btn--primary" disabled={busy || code.length !== 6}>Bestätigen</button><button type="button" className="btn btn--ghost" onClick={() => setStep('phone')}>Andere Nummer</button></div>
        </form>
      )}
      {user.smsPhone && step === 'idle' && (
        <button className="btn btn--ghost btn--sm" style={{ alignSelf: 'flex-start' }} onClick={async () => { await api.del('/api/me/sms'); await refresh(); toast('SMS-Nummer entfernt'); }}>SMS-Nummer entfernen</button>
      )}
    </div>
  );
}
