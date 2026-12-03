import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ROLE_LABEL } from '@hauslotse/shared';
import { api, fieldErrors } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Field, useToast } from '../../ui';

export function ProfilePage() {
  const { me, refresh, logout, staff } = useAuth();
  const toast = useToast();
  const [name, setName] = useState(me!.user.name);
  const [phone, setPhone] = useState(me!.user.phone ?? '');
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
        <p className="muted" style={{ marginTop: 6 }}>{me!.organization.name} · {ROLE_LABEL[me!.role]}</p>
      </div>
      {!staff && me!.tenancies.length > 0 && (
        <div className="card">
          <h3>Meine Wohnungen</h3>
          <div className="list" style={{ marginTop: 6 }}>
            {me!.tenancies.map((t) => (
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
        <div className="subtle">E-Mail: {me!.user.email}</div>
        <div><button className="btn btn--primary">Speichern</button></div>
      </form>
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
