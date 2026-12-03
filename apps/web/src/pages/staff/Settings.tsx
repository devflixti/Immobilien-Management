import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SsoConfigDTO } from '@hauslotse/shared';
import { api, fieldErrors } from '../../lib/api';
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
  'org.onboarded': 'Verwaltung eingerichtet',
  'org.sms_enabled': 'SMS für Termine eingeschaltet',
  'org.sms_disabled': 'SMS für Termine ausgeschaltet',
  'user.sms_verified': 'SMS-Nummer bestätigt',
  'appointment.created': 'Termin geplant',
  'appointment.updated': 'Termin geändert',
  'appointment.cancelled': 'Termin abgesagt',
  'staff_invite.created': 'Team-Einladung verschickt',
  'staff_invite.redeemed': 'Team-Einladung angenommen',
  'sso.provisioned': 'Konto per SSO angelegt',
  'auth.password_reset': 'Passwort zurückgesetzt',
  'auth.sso_login': 'Anmeldung per SSO',
  'sso.configured': 'SSO konfiguriert',
  'sso.removed': 'SSO entfernt',
  'platform.org_updated': 'Status durch Betreiber geändert',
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
      {me!.role !== 'caretaker' && <SmsCard />}
      {isAdmin && <SsoCard />}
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

// ------------------------------------------------------------------ Firmenanmeldung (SSO)
const PRESETS: Array<{ name: string; issuer: string; hint: string }> = [
  { name: 'Microsoft Entra ID', issuer: 'https://login.microsoftonline.com/<TENANT-ID>/v2.0', hint: 'Azure-Portal → App-Registrierungen → Neue Registrierung; Plattform „Web“, Umleitungs-URI (siehe oben) eintragen.' },
  { name: 'Google Workspace', issuer: 'https://accounts.google.com', hint: 'Google Cloud Console → APIs & Dienste → Anmeldedaten → OAuth-Client-ID (Webanwendung).' },
  { name: 'Keycloak', issuer: 'https://<host>/realms/<realm>', hint: 'Realm → Clients → Client anlegen (OpenID Connect, Client authentication an).' },
  { name: 'Zitadel / Authentik / Okta', issuer: 'https://<ihre-instanz>', hint: 'Neue OIDC-Web-Anwendung anlegen; Issuer-URL steht in der Anwendung.' },
];

function SsoCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['sso'], queryFn: () => api.get<SsoConfigDTO>('/api/sso') });
  const [f, setF] = useState<(Omit<SsoConfigDTO, 'allowedDomains' | 'configured' | 'hasSecret' | 'redirectUri'> & { domains: string; clientSecret: string }) | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [test, setTest] = useState<{ ok: boolean; error?: string; issuer?: string } | null>(null);
  const c = q.data;
  const form = f ?? (c ? { enabled: c.enabled, label: c.label, issuer: c.issuer, clientId: c.clientId, clientSecret: '', domains: c.allowedDomains.join(', '), autoProvision: c.autoProvision, defaultRole: c.defaultRole } : null);
  const errs = fieldErrors(err);
  const save = useMutation({
    mutationFn: () => api.put('/api/sso', {
      enabled: form!.enabled, label: form!.label, issuer: form!.issuer.trim(), clientId: form!.clientId.trim(),
      clientSecret: form!.clientSecret || null,
      allowedDomains: form!.domains.split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean),
      autoProvision: form!.autoProvision, defaultRole: form!.defaultRole,
    }),
    onSuccess: () => { setF(null); setErr(null); qc.invalidateQueries({ queryKey: ['sso'] }); toast('Firmenanmeldung gespeichert'); },
    onError: (e) => { setErr(e); toast((e as Error).message, 'error'); },
  });
  const remove = useMutation({
    mutationFn: () => api.del('/api/sso'),
    onSuccess: () => { setF(null); qc.invalidateQueries({ queryKey: ['sso'] }); toast('Firmenanmeldung entfernt'); },
  });
  if (!form || !c) return null;
  const set = (patch: Partial<typeof form>) => setF({ ...form, ...patch });

  return (
    <div className="card stack" style={{ marginTop: 18 }}>
      <div className="card__head">
        <h3>Firmenanmeldung (SSO)</h3>
        {c.configured && <span className={`badge ${c.enabled ? 'badge--done' : ''}`}>{c.enabled ? 'aktiv' : 'aus'}</span>}
      </div>
      <p className="subtle">Ihr Team meldet sich mit dem bestehenden Firmenkonto an – Microsoft 365, Google Workspace oder jeder OpenID-Connect-Anbieter. Passwörter bleiben bei Ihrem Anbieter, MFA-Regeln gelten automatisch. Mieter:innen nutzen weiterhin E-Mail &amp; Passwort.</p>
      <details>
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>So richten Sie es ein</summary>
        <ol className="subtle" style={{ margin: '8px 0 0 18px', display: 'grid', gap: 6 }}>
          <li>Beim Anbieter eine Web-Anwendung anlegen und als Umleitungs-URI eintragen:<br /><code style={{ userSelect: 'all' }}>{c.redirectUri}</code></li>
          {PRESETS.map((p) => <li key={p.name}><b>{p.name}</b>: {p.hint}<br />Issuer: <code>{p.issuer}</code></li>)}
          <li>Client-ID und Client-Secret hier eintragen, E-Mail-Domain(s) Ihres Teams angeben, „Verbindung testen“.</li>
        </ol>
      </details>
      {!!err && !Object.keys(errs).length && <ErrorBox error={err} />}
      <div className="grid grid--2">
        <Field label="Issuer-URL" error={errs.issuer}>{(id) => <input id={id} className="input mono" placeholder="https://login.microsoftonline.com/…/v2.0" value={form.issuer} onChange={(e) => set({ issuer: e.target.value })} />}</Field>
        <Field label="Beschriftung des Knopfs" error={errs.label}>{(id) => <input id={id} className="input" value={form.label} onChange={(e) => set({ label: e.target.value })} />}</Field>
        <Field label="Client-ID" error={errs.clientId}>{(id) => <input id={id} className="input mono" value={form.clientId} onChange={(e) => set({ clientId: e.target.value })} />}</Field>
        <Field label="Client-Secret" hint={c.hasSecret ? 'Gespeichert (verschlüsselt). Leer lassen = unverändert.' : 'Wird verschlüsselt gespeichert und nie wieder angezeigt.'} error={errs.clientSecret}>
          {(id) => <input id={id} className="input mono" type="password" autoComplete="off" placeholder={c.hasSecret ? '••••••••' : ''} value={form.clientSecret} onChange={(e) => set({ clientSecret: e.target.value })} />}
        </Field>
      </div>
      <Field label="Erlaubte E-Mail-Domains" hint="Komma-getrennt, z. B. verwaltung-nord.de, vn-gruppe.de" error={errs.allowedDomains}>{(id) => <input id={id} className="input" value={form.domains} onChange={(e) => set({ domains: e.target.value })} />}</Field>
      <label className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
        <input type="checkbox" checked={form.autoProvision} onChange={(e) => set({ autoProvision: e.target.checked })} />
        <span>Neue Kolleg:innen automatisch anlegen
          <span className="subtle" style={{ display: 'block' }}>Wer sich mit einer erlaubten Domain anmeldet, bekommt sofort Zugang als{' '}
            <select className="select select--sm" style={{ width: 'auto', display: 'inline-block' }} value={form.defaultRole} onChange={(e) => set({ defaultRole: e.target.value as 'manager' | 'caretaker' })}>
              <option value="caretaker">Hausmeister:in</option><option value="manager">Verwalter:in</option>
            </select>. Aus: nur eingeladene Personen.</span>
        </span>
      </label>
      <label className="row" style={{ gap: 10 }}>
        <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <span><b>Firmenanmeldung aktiv</b></span>
      </label>
      {test && (
        <div className={`banner ${test.ok ? 'banner--ok' : 'banner--warn'}`}><span className="banner__icon">{test.ok ? '✓' : '⚠️'}</span>
          <div>{test.ok ? <>Anbieter erreichbar: <code>{test.issuer}</code></> : <>Verbindung fehlgeschlagen: {test.error}</>}</div>
        </div>
      )}
      <div className="row row--wrap" style={{ gap: 8 }}>
        <button className="btn btn--primary" disabled={save.isPending} onClick={() => save.mutate()}>Speichern</button>
        <button className="btn" disabled={!form.issuer || !form.clientId} onClick={async () => {
          setTest(null);
          try { setTest(await api.post('/api/sso/test', { issuer: form.issuer.trim(), clientId: form.clientId.trim() })); }
          catch (e) { setTest({ ok: false, error: (e as Error).message }); }
        }}>Verbindung testen</button>
        {c.configured && <button className="btn btn--ghost" onClick={() => window.confirm('Firmenanmeldung entfernen? Verknüpfte Konten können sich danach nur noch mit Passwort anmelden.') && remove.mutate()}>Entfernen</button>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ SMS für Termine
function SmsCard() {
  const { me, refresh } = useAuth();
  const toast = useToast();
  const isAdmin = me!.role === 'admin';
  const usage = useQuery({ queryKey: ['sms-usage'], queryFn: () => api.get<{ available: boolean; thisMonth: number; lastMonth: number; pending: number }>('/api/organization/sms-usage') });
  const on = me!.organization.smsEnabled;
  const toggle = useMutation({
    mutationFn: (v: boolean) => api.patch('/api/organization', { smsEnabled: v }),
    onSuccess: async (_d, v) => { await refresh(); toast(v ? 'Mieter:innen können jetzt SMS wählen' : 'SMS ausgeschaltet – Termine gehen wieder per E-Mail'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const u = usage.data;
  const euro = (n: number) => (n * 0.08).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
  return (
    <div className="card stack" style={{ marginTop: 18 }}>
      <div className="card__head"><h3>SMS für Termine</h3>{on ? <span className="badge badge--done">eingeschaltet</span> : <span className="badge">aus</span>}</div>
      <p className="subtle">Mieter:innen können wählen, ob sie Terminanfragen, Änderungen und Erinnerungen per E-Mail, per SMS oder nur im Portal bekommen. SMS kosten pro Nachricht (ca. 7–8 Cent in Deutschland) und erreichen auch Menschen, die selten Mails lesen. Die Nummer wird per Code bestätigt; Sie sehen nur, welchen Weg jemand gewählt hat.</p>
      {u && !u.available && <div className="banner banner--warn"><span className="banner__icon">ℹ️</span><div>Auf diesem Server ist noch kein SMS-Anbieter eingerichtet (SMS_URL, siehe docs/BETRIEB.md).</div></div>}
      {u && (
        <div className="row row--wrap" style={{ gap: 18 }}>
          <div><div className="kpi__label">Dieser Monat</div><b style={{ fontSize: 20 }}>{u.thisMonth} SMS</b> <span className="subtle">≈ {euro(u.thisMonth)}</span></div>
          <div><div className="kpi__label">Letzter Monat</div><b style={{ fontSize: 20 }}>{u.lastMonth} SMS</b> <span className="subtle">≈ {euro(u.lastMonth)}</span></div>
          {u.pending > 0 && <div><div className="kpi__label">In Warteschlange</div><b style={{ fontSize: 20 }}>{u.pending}</b></div>}
        </div>
      )}
      {isAdmin ? (
        <div><button className={`btn ${on ? '' : 'btn--primary'}`} disabled={toggle.isPending || (!on && !u?.available)} onClick={() => toggle.mutate(!on)}>{on ? 'SMS ausschalten' : 'SMS anbieten'}</button></div>
      ) : <p className="subtle">Ein- und ausschalten kann die Administration.</p>}
    </div>
  );
}
