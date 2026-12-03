import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { dateTime } from '../../lib/format';
import { ErrorBox, Field, Loading, useToast } from '../../ui';

interface AuditRow { id: string; action: string; entity: string | null; entity_id: string | null; data: Record<string, unknown>; ip: string | null; created_at: string; actor: string | null }

const ACTION_LABEL: Record<string, string> = {
  'auth.login': 'Anmeldung',
  'auth.login_failed': 'Fehlgeschlagene Anmeldung',
  'auth.password_changed': 'Passwort geändert',
  'building.deleted': 'Haus gelöscht',
  'building.imported': 'Adressliste importiert',
  'invite.created': 'Einladung erstellt',
  'invite.redeemed': 'Einladung eingelöst',
  'tenancy.ended': 'Auszug eingetragen',
  'member.created': 'Mitarbeiter angelegt',
  'member.updated': 'Nutzer geändert',
  'ticket.deleted': 'Ticket gelöscht',
  'ticket.published': 'Ticket veröffentlicht',
  'data.exported': 'Datenexport (DSGVO)',
  'org.setup': 'Einrichtung',
};

export function SettingsPage() {
  const { me, refresh } = useAuth();
  const toast = useToast();
  const isAdmin = me!.role === 'admin';
  const [name, setName] = useState(me!.organization.name);
  const [phone, setPhone] = useState(me!.organization.emergencyPhone ?? '');
  const save = useMutation({
    mutationFn: () => api.patch('/api/organization', { name, emergencyPhone: phone.trim() || null }),
    onSuccess: async () => { await refresh(); toast('Gespeichert'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const audit = useQuery({ queryKey: ['audit'], queryFn: () => api.get<AuditRow[]>('/api/audit'), enabled: isAdmin });
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(); };

  return (
    <div className="page">
      <div className="page__head"><div><h1>Einstellungen</h1><p className="muted">Organisation, Sicherheit und Protokoll.</p></div><Link to="/profile" className="btn">Mein Profil →</Link></div>
      <div className="grid grid--2">
        <form className="card stack" onSubmit={submit}>
          <h3>Organisation</h3>
          <Field label="Name der Hausverwaltung" hint="Erscheint im Portal und auf Einladungsbriefen">{(id) => <input id={id} className="input" value={name} onChange={(e) => setName(e.target.value)} disabled={!isAdmin} required />}</Field>
          <Field label="Notdienst-Telefon" hint="Wird Mietern bei Notfall-Kategorien prominent angezeigt">{(id) => <input id={id} className="input" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} disabled={!isAdmin} />}</Field>
          {isAdmin ? <div><button className="btn btn--primary" disabled={save.isPending}>Speichern</button></div> : <p className="subtle">Nur die Administration kann diese Angaben ändern.</p>}
        </form>
        <div className="card stack">
          <h3>Sicherheit & Datenschutz</h3>
          <ul className="stack" style={{ ['--gap' as string]: '8px', paddingLeft: 18, margin: 0 }}>
            <li>Strikte Mandantentrennung in der Datenbank (Row-Level-Security) – auch bei Programmfehlern sieht niemand fremde Daten.</li>
            <li>Mieter sehen nur ihre Wohnung, ihre Meldungen und von Ihnen freigegebene Hausinfos – nie, wer etwas gemeldet hat.</li>
            <li>Fotos werden beim Upload neu kodiert, GPS-/Kameradaten (EXIF) entfernt.</li>
            <li>Passwörter mit Argon2id, Sitzungen serverseitig widerrufbar, Schutz gegen CSRF & Brute-Force.</li>
            <li>Jede/r Nutzer:in kann die eigenen Daten jederzeit exportieren (Art. 15/20 DSGVO).</li>
            <li>Keine Tracker, keine externen Schriften, keine Werbe-Cookies.</li>
          </ul>
        </div>
      </div>
      {isAdmin && (
        <div className="card" style={{ marginTop: 18 }}>
          <div className="card__head"><h3>Protokoll</h3><span className="subtle">Letzte 300 sicherheitsrelevante Aktionen</span></div>
          {audit.isLoading ? <Loading /> : audit.error ? <ErrorBox error={audit.error} /> : (
            <div className="table-wrap" style={{ maxHeight: 480, overflow: 'auto' }}>
              <table className="table">
                <thead><tr><th>Zeit</th><th>Aktion</th><th>Wer</th><th>Details</th><th>IP</th></tr></thead>
                <tbody>
                  {audit.data!.map((r) => (
                    <tr key={r.id}>
                      <td className="nowrap subtle">{dateTime(r.created_at)}</td>
                      <td>{ACTION_LABEL[r.action] ?? r.action}</td>
                      <td>{r.actor ?? '—'}</td>
                      <td className="subtle mono" style={{ fontSize: 12 }}>{r.data && Object.keys(r.data).length ? JSON.stringify(r.data) : ''}</td>
                      <td className="subtle mono" style={{ fontSize: 12 }}>{r.ip ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
