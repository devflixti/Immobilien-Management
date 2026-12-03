/**
 * Betreiber-Konsole: Kund:innen (Verwaltungen) einladen, beobachten, sperren, löschen.
 * Zeigt bewusst nur Kennzahlen – keine Tickets, Mieter:innen oder Fotos der Verwaltungen.
 */
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { OrgInviteDTO, OrgStatus, PlatformOrgDTO } from '@hauslotse/shared';
import { api, fieldErrors } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { dateShort, dateTime, relTime } from '../../lib/format';
import { Empty, ErrorBox, Field, Loading, Modal, Seg, useConfirm, useToast } from '../../ui';

type Tab = 'orgs' | 'invites' | 'operators' | 'audit';

const STATUS: Record<OrgStatus, { label: string; cls: string }> = {
  trial: { label: 'Testphase', cls: 'badge--open' },
  active: { label: 'Aktiv', cls: 'badge--done' },
  suspended: { label: 'Gesperrt', cls: 'badge--emergency' },
};

export function PlatformConsole() {
  const [tab, setTab] = useState<Tab>('orgs');
  const [inviting, setInviting] = useState(false);
  return (
    <div className="page stack" style={{ ['--gap' as string]: '18px' }}>
      <div className="row row--between row--wrap">
        <div>
          <h1>Betreiber-Konsole</h1>
          <p className="muted" style={{ marginTop: 6 }}>Alle Kund:innen auf einen Blick. Inhalte der Verwaltungen bleiben privat – hier gibt es nur Kennzahlen.</p>
        </div>
        <button className="btn btn--primary" onClick={() => setInviting(true)}>+ Verwaltung einladen</button>
      </div>
      <Seg<Tab>
        label="Bereich"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'orgs', label: 'Verwaltungen' },
          { value: 'invites', label: 'Einladungen' },
          { value: 'operators', label: 'Betreiber' },
          { value: 'audit', label: 'Protokoll' },
        ]}
      />
      {tab === 'orgs' && <Orgs />}
      {tab === 'invites' && <Invites onNew={() => setInviting(true)} />}
      {tab === 'operators' && <Operators />}
      {tab === 'audit' && <Audit />}
      {inviting && <InviteOrg onClose={() => { setInviting(false); setTab('invites'); }} />}
    </div>
  );
}

// ------------------------------------------------------------------ Verwaltungen
function Orgs() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const { me, switchOrg } = useAuth();
  const { data, isLoading, error } = useQuery({ queryKey: ['platform-orgs'], queryFn: () => api.get<PlatformOrgDTO[]>('/api/platform/organizations') });
  const upd = useMutation({
    mutationFn: ({ id, ...b }: { id: string; status?: OrgStatus; trialEndsAt?: string }) => api.patch(`/api/platform/organizations/${id}`, b),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['platform-orgs'] }); toast('Gespeichert'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const memberOf = new Set(useAuthOrgs());
  const del = useMutation({
    mutationFn: ({ id, confirmName }: { id: string; confirmName: string }) => api.del(`/api/platform/organizations/${id}`, { confirmName }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['platform-orgs'] }); toast('Verwaltung endgültig gelöscht'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  if (isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const list = data ?? [];
  const sum = (k: keyof PlatformOrgDTO['stats']) => list.reduce((a, o) => a + o.stats[k], 0);

  return (
    <>
      <div className="grid grid--kpi">
        <div className="card kpi"><div className="kpi__label">Verwaltungen</div><div className="kpi__value">{list.length}</div></div>
        <div className="card kpi"><div className="kpi__label">davon in Testphase</div><div className="kpi__value">{list.filter((o) => o.status === 'trial').length}</div></div>
        <div className="card kpi"><div className="kpi__label">Wohnungen gesamt</div><div className="kpi__value">{sum('units')}</div></div>
        <div className="card kpi"><div className="kpi__label">Mieter:innen gesamt</div><div className="kpi__value">{sum('tenants')}</div></div>
      </div>
      {list.length === 0 ? (
        <Empty icon="🏢" title="Noch keine Verwaltungen">Laden Sie Ihre erste Kundin ein.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>Verwaltung</th><th>Status</th><th>Admin</th><th>Häuser / Whg.</th><th>Personen</th><th>Tickets</th><th>Zuletzt aktiv</th><th /></tr>
            </thead>
            <tbody>
              {list.map((o) => (
                <tr key={o.id}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{o.name}</div>
                    <div className="subtle" style={{ fontSize: 12 }}>seit {dateShort(o.createdAt)}</div>
                  </td>
                  <td>
                    <span className={`badge ${STATUS[o.status].cls}`}>{trialExpired(o) ? 'Abgelaufen' : STATUS[o.status].label}</span>
                    {(o.status === 'trial' || trialExpired(o)) && o.trialEndsAt && <div className="subtle" style={{ fontSize: 12, marginTop: 2 }}>{trialExpired(o) ? 'Testphase bis' : 'bis'} {dateShort(o.trialEndsAt)}</div>}
                  </td>
                  <td>
                    {o.admins.slice(0, 2).map((a) => <div key={a.email} style={{ fontSize: 13 }}>{a.name}<div className="subtle" style={{ fontSize: 12 }}>{a.email}</div></div>)}
                    {o.admins.length === 0 && <span className="subtle">–</span>}
                  </td>
                  <td>{o.stats.buildings} / {o.stats.units}</td>
                  <td>{o.stats.tenants} Mieter · {o.stats.staff} Team</td>
                  <td>{o.stats.openTickets} offen<div className="subtle" style={{ fontSize: 12 }}>{o.stats.tickets30d} in 30 Tagen</div></td>
                  <td className="subtle">{o.lastActivity ? relTime(o.lastActivity) : '–'}</td>
                  <td>
                    <div className="row" style={{ gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                      {memberOf.has(o.id) && me?.organization.id !== o.id && (
                        <button className="btn btn--sm btn--ghost" onClick={() => void switchOrg(o.id)}>Öffnen</button>
                      )}
                      {(o.status === 'trial' || trialExpired(o)) && (
                        <>
                          <button className="btn btn--sm" onClick={() => upd.mutate({ id: o.id, status: 'active' })}>Aktivieren</button>
                          <button className="btn btn--sm btn--ghost" onClick={() => upd.mutate({ id: o.id, trialEndsAt: plusDays(o.trialEndsAt, 14) })}>+14 Tage</button>
                        </>
                      )}
                      {o.status !== 'suspended' ? (
                        <button className="btn btn--sm btn--ghost" onClick={() => confirm(`„${o.name}“ sperren? Alle Nutzer:innen werden sofort abgemeldet; Daten bleiben erhalten.`) && upd.mutate({ id: o.id, status: 'suspended' })}>Sperren</button>
                      ) : (
                        <>
                          {!trialExpired(o) && <button className="btn btn--sm" onClick={() => upd.mutate({ id: o.id, status: 'active' })}>Entsperren</button>}
                          <button
                            className="btn btn--sm btn--danger"
                            onClick={() => {
                              const name = window.prompt(`ENDGÜLTIG löschen – inkl. aller Häuser, Tickets und Fotos.\nZur Bestätigung den Namen eingeben:\n${o.name}`);
                              if (name) del.mutate({ id: o.id, confirmName: name });
                            }}
                          >Löschen</button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="subtle">„Öffnen“ gibt es nur für Verwaltungen, in denen Sie selbst Mitglied sind. Betreiber:innen haben keinen Lesezugriff auf Kundendaten.</p>
    </>
  );
}

function useAuthOrgs() {
  const { session } = useAuth();
  return (session?.organizations ?? []).map((o) => o.id);
}

const trialExpired = (o: PlatformOrgDTO) => o.status === 'suspended' && o.suspendedReason === 'trial_expired';

function plusDays(isoDate: string | null, days: number) {
  const base = isoDate && new Date(isoDate) > new Date() ? new Date(isoDate) : new Date();
  base.setDate(base.getDate() + days);
  return base.toISOString().slice(0, 10);
}

// ------------------------------------------------------------------ Einladungen
function inviteState(i: OrgInviteDTO) {
  if (i.usedAt) return { label: 'Angenommen', cls: 'badge--done' };
  if (i.revokedAt) return { label: 'Zurückgezogen', cls: '' };
  if (new Date(i.expiresAt) < new Date()) return { label: 'Abgelaufen', cls: '' };
  return { label: 'Offen', cls: 'badge--open' };
}

function Invites({ onNew }: { onNew: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data, isLoading } = useQuery({ queryKey: ['platform-invites'], queryFn: () => api.get<OrgInviteDTO[]>('/api/platform/org-invites') });
  const revoke = useMutation({
    mutationFn: (id: string) => api.post(`/api/platform/org-invites/${id}/revoke`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['platform-invites'] }); toast('Einladung zurückgezogen'); },
  });
  if (isLoading) return <Loading />;
  if (!data?.length) return <Empty icon="✉️" title="Noch keine Einladungen"><button className="btn btn--primary" onClick={onNew}>Erste Verwaltung einladen</button></Empty>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>Verwaltung</th><th>Kontakt</th><th>Test</th><th>Status</th><th>Gültig bis</th><th /></tr></thead>
        <tbody>
          {data.map((i) => {
            const st = inviteState(i);
            return (
              <tr key={i.id}>
                <td style={{ fontWeight: 600 }}>{i.orgName}</td>
                <td>{i.contactName && <div>{i.contactName}</div>}<div className="subtle" style={{ fontSize: 12 }}>{i.email}</div></td>
                <td>{i.trialDays ? `${i.trialDays} Tage` : 'direkt aktiv'}</td>
                <td><span className={`badge ${st.cls}`}>{st.label}</span></td>
                <td className="subtle">{dateShort(i.expiresAt)}</td>
                <td style={{ textAlign: 'right' }}>{st.label === 'Offen' && <button className="btn btn--sm btn--ghost" onClick={() => revoke.mutate(i.id)}>Zurückziehen</button>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function InviteOrg({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ orgName: '', email: '', contactName: '', trialDays: 30, validDays: 14 });
  const [err, setErr] = useState<unknown>(null);
  const [created, setCreated] = useState<OrgInviteDTO | null>(null);
  const errs = fieldErrors(err);
  const m = useMutation({
    mutationFn: () => api.post<OrgInviteDTO>('/api/platform/org-invites', { ...f, contactName: f.contactName || null }),
    onSuccess: (r) => { setCreated(r); qc.invalidateQueries({ queryKey: ['platform-invites'] }); },
    onError: setErr,
  });
  const submit = (e: FormEvent) => { e.preventDefault(); setErr(null); m.mutate(); };
  const url = created?.link ? `${location.origin}${created.link}` : '';

  if (created) {
    return (
      <Modal title="Einladung verschickt" onClose={onClose} footer={<button className="btn btn--primary" onClick={onClose}>Fertig</button>}>
        <div className="stack">
          <p>Wir haben <b>{created.email}</b> eine E-Mail mit dem Einrichtungslink geschickt. Sie können den Link auch direkt weitergeben:</p>
          <div className="row" style={{ gap: 8 }}>
            <input className="input grow" readOnly value={url} onFocus={(e) => e.target.select()} />
            <button className="btn" onClick={() => void navigator.clipboard.writeText(url)}>Kopieren</button>
          </div>
          <p className="subtle">Der Link ist bis {dateShort(created.expiresAt)} gültig und funktioniert genau einmal. Er wird nur jetzt angezeigt.</p>
        </div>
      </Modal>
    );
  }
  return (
    <Modal
      title="Neue Verwaltung einladen"
      onClose={onClose}
      footer={<><button className="btn btn--ghost" onClick={onClose}>Abbrechen</button><button className="btn btn--primary" form="org-invite" disabled={m.isPending}>Einladung senden</button></>}
    >
      <form id="org-invite" className="stack" onSubmit={submit}>
        {!!err && !Object.keys(errs).length && <ErrorBox error={err} />}
        <Field label="Name der Hausverwaltung" error={errs.orgName} hint="Kann bei der Einrichtung noch angepasst werden">{(id) => <input id={id} className="input" required value={f.orgName} onChange={(e) => setF({ ...f, orgName: e.target.value })} />}</Field>
        <div className="grid grid--2">
          <Field label="Ansprechpartner:in" error={errs.contactName}>{(id) => <input id={id} className="input" value={f.contactName} onChange={(e) => setF({ ...f, contactName: e.target.value })} />}</Field>
          <Field label="E-Mail" error={errs.email} hint="Wird erste:r Admin">{(id) => <input id={id} className="input" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />}</Field>
        </div>
        <div className="grid grid--2">
          <Field label="Testphase (Tage)" error={errs.trialDays} hint="0 = direkt aktiv">{(id) => <input id={id} className="input" type="number" min={0} max={365} value={f.trialDays} onChange={(e) => setF({ ...f, trialDays: Number(e.target.value) })} />}</Field>
          <Field label="Link gültig (Tage)" error={errs.validDays}>{(id) => <input id={id} className="input" type="number" min={1} max={60} value={f.validDays} onChange={(e) => setF({ ...f, validDays: Number(e.target.value) })} />}</Field>
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ Betreiber & Protokoll
function Operators() {
  const { data, isLoading } = useQuery({ queryKey: ['platform-operators'], queryFn: () => api.get<Array<{ userId: string; name: string; email: string; createdAt: string }>>('/api/platform/operators') });
  if (isLoading) return <Loading />;
  return (
    <div className="stack">
      <div className="card">
        <div className="list">
          {data?.map((o) => (
            <div key={o.userId} className="list__item">
              <div className="list__icon">🛡️</div>
              <div className="grow"><div className="list__title">{o.name}</div><div className="list__meta">{o.email}</div></div>
              <span className="subtle">seit {dateShort(o.createdAt)}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="banner"><span className="banner__icon">ℹ️</span><div>Betreiber-Zugänge werden aus Sicherheitsgründen nicht im Browser vergeben, sondern auf dem Server: <code>pnpm --filter @hauslotse/api operator add name@firma.de</code></div></div>
    </div>
  );
}

const ACTION: Record<string, string> = {
  'platform.org_invited': 'Einladung verschickt',
  'platform.org_invite_revoked': 'Einladung zurückgezogen',
  'platform.org_updated': 'Verwaltung geändert',
  'platform.org_deleted': 'Verwaltung gelöscht',
  'org.onboarded': 'Verwaltung eingerichtet',
  'platform.operator_added': 'Betreiber:in hinzugefügt',
  'platform.operator_removed': 'Betreiber:in entfernt',
};

function Audit() {
  const { data, isLoading } = useQuery({
    queryKey: ['platform-audit'],
    queryFn: () => api.get<Array<{ id: string; action: string; data: Record<string, unknown>; createdAt: string; actor: string | null }>>('/api/platform/audit'),
  });
  if (isLoading) return <Loading />;
  if (!data?.length) return <Empty icon="📜" title="Noch keine Einträge" />;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>Zeit</th><th>Aktion</th><th>Wer</th><th>Details</th></tr></thead>
        <tbody>
          {data.map((a) => (
            <tr key={a.id}>
              <td className="subtle" style={{ whiteSpace: 'nowrap' }}>{dateTime(a.createdAt)}</td>
              <td>{ACTION[a.action] ?? a.action}</td>
              <td>{a.actor ?? '–'}</td>
              <td className="subtle" style={{ fontSize: 12 }}>{Object.entries(a.data ?? {}).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' · ')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
