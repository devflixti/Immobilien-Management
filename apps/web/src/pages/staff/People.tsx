import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ROLE_LABEL, type MemberDTO, type Role, type StaffInviteDTO } from '@hauslotse/shared';
import { api, fieldErrors } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { dateShort, relTime } from '../../lib/format';
import { Avatar } from '../../App';
import { Empty, ErrorBox, Field, Loading, Modal, Seg, useConfirm, useToast } from '../../ui';

export function PeoplePage() {
  const { me } = useAuth();
  const isAdmin = me!.role === 'admin';
  const [scope, setScope] = useState<'staff' | 'tenant'>('tenant');
  const [filter, setFilter] = useState('');
  const [creating, setCreating] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const q = useQuery({ queryKey: ['members', scope], queryFn: () => api.get<MemberDTO[]>(`/api/members?role=${scope}`) });
  const upd = useMutation({
    mutationFn: ({ userId, ...body }: { userId: string; role?: Role; active?: boolean }) => api.patch(`/api/members/${userId}`, body),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['members'] }); toast('Gespeichert'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const list = (q.data ?? []).filter((m) => !filter || `${m.name} ${m.email} ${m.units.map((u) => `${u.unitLabel} ${u.buildingName}`).join(' ')}`.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="page">
      <div className="page__head">
        <div><h1>Nutzer</h1><p className="muted">Mieter:innen kommen per Einladungscode ins Portal (Haus → Wohnung → Einladen). Ihr Team laden Admins per E-Mail ein.</p></div>
        {isAdmin && scope === 'staff' && <button className="btn btn--primary" onClick={() => setCreating(true)}>+ Mitarbeiter:in einladen</button>}
      </div>
      <div className="filters">
        <Seg value={scope} onChange={setScope} options={[{ value: 'tenant', label: '👥 Mieter:innen' }, { value: 'staff', label: '🧑‍💼 Team' }]} />
        <input className="input input--sm" style={{ maxWidth: 280 }} placeholder="Name, E-Mail, Wohnung" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Nutzer filtern" />
      </div>
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : list.length === 0 ? (
        <div className="card"><Empty icon="👥" title="Keine Einträge">{scope === 'tenant' ? 'Laden Sie Mieter:innen über die Wohnungsliste eines Hauses ein.' : ''}</Empty></div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Name</th><th>{scope === 'tenant' ? 'Wohnung' : 'Rolle'}</th><th>Kontakt</th><th>Zuletzt aktiv</th><th /></tr></thead>
            <tbody>
              {list.map((m) => {
                const self = m.userId === me!.user.id;
                return (
                  <tr key={m.userId} style={{ opacity: m.active ? 1 : 0.55 }}>
                    <td><div className="row" style={{ gap: 10 }}><Avatar name={m.name} /><div><b>{m.name}</b>{self && <span className="subtle"> (Sie)</span>}{!m.active && <div className="badge">deaktiviert</div>}</div></div></td>
                    <td>
                      {scope === 'tenant'
                        ? m.units.length ? m.units.map((u) => <div key={u.unitId}>{u.unitLabel} <span className="subtle">· {u.buildingName}</span></div>) : <span className="subtle">ausgezogen</span>
                        : isAdmin && !self ? (
                          <select className="select select--sm" style={{ width: 'auto' }} value={m.role} onChange={(e) => upd.mutate({ userId: m.userId, role: e.target.value as Role })} aria-label={`Rolle von ${m.name}`}>
                            <option value="admin">{ROLE_LABEL.admin}</option><option value="manager">{ROLE_LABEL.manager}</option><option value="caretaker">{ROLE_LABEL.caretaker}</option>
                          </select>
                        ) : ROLE_LABEL[m.role]}
                    </td>
                    <td className="subtle"><a href={`mailto:${m.email}`}>{m.email}</a>{m.phone && <div><a href={`tel:${m.phone}`}>{m.phone}</a></div>}</td>
                    <td className="subtle nowrap">{m.lastLoginAt ? relTime(m.lastLoginAt) : 'nie'}</td>
                    <td style={{ textAlign: 'right' }}>
                      {isAdmin && !self && (m.active
                        ? <button className="btn btn--sm btn--ghost" onClick={() => confirm(`Zugang von ${m.name} sperren? Alle Sitzungen werden sofort beendet.`) && upd.mutate({ userId: m.userId, active: false })}>Sperren</button>
                        : <button className="btn btn--sm" onClick={() => upd.mutate({ userId: m.userId, active: true })}>Entsperren</button>)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {isAdmin && scope === 'staff' && <PendingInvites />}
      <div className="card card--flat" style={{ marginTop: 18 }}>
        <h3>Rollen im Überblick</h3>
        <dl className="dl" style={{ marginTop: 10 }}>
          <dt>{ROLE_LABEL.admin}</dt><dd>Alles, inkl. Team, Löschen, Protokoll</dd>
          <dt>{ROLE_LABEL.manager}</dt><dd>Häuser, Wohnungen, Einladungen, Tickets, Pinnwand</dd>
          <dt>{ROLE_LABEL.caretaker}</dt><dd>Tickets sehen, bearbeiten, kommentieren – keine Stammdaten</dd>
          <dt>{ROLE_LABEL.tenant}</dt><dd>Nur eigene Wohnung, eigene Meldungen und öffentliche Infos des eigenen Hauses</dd>
        </dl>
      </div>
      {creating && <CreateStaff onClose={() => setCreating(false)} />}
    </div>
  );
}

function PendingInvites() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data = [] } = useQuery({ queryKey: ['staff-invites'], queryFn: () => api.get<StaffInviteDTO[]>('/api/members/invites') });
  const revoke = useMutation({
    mutationFn: (id: string) => api.post(`/api/members/invites/${id}/revoke`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['staff-invites'] }); toast('Einladung zurückgezogen'); },
  });
  const open = data.filter((i) => !i.usedAt && !i.revokedAt && new Date(i.expiresAt) > new Date());
  if (!open.length) return null;
  return (
    <div className="card" style={{ marginTop: 18 }}>
      <h3>Offene Einladungen</h3>
      <div className="list" style={{ marginTop: 6 }}>
        {open.map((i) => (
          <div key={i.id} className="list__item">
            <div className="list__icon">✉️</div>
            <div className="grow">
              <div className="list__title">{i.nameHint ? `${i.nameHint} · ` : ''}{i.email}</div>
              <div className="list__meta">{ROLE_LABEL[i.role]} · gültig bis {dateShort(i.expiresAt)}</div>
            </div>
            <button className="btn btn--sm btn--ghost" onClick={() => revoke.mutate(i.id)}>Zurückziehen</button>
          </div>
        ))}
      </div>
    </div>
  );
}

function CreateStaff({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<'invite' | 'password'>('invite');
  return mode === 'invite' ? <InviteStaff onClose={onClose} onPassword={() => setMode('password')} /> : <CreateWithPassword onClose={onClose} />;
}

function InviteStaff({ onClose, onPassword }: { onClose: () => void; onPassword: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ email: '', nameHint: '', role: 'manager' as 'admin' | 'manager' | 'caretaker', validDays: 7 });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [err, setErr] = useState<unknown>(null);
  const [created, setCreated] = useState<StaffInviteDTO | null>(null);
  const m = useMutation({
    mutationFn: () => api.post<StaffInviteDTO>('/api/members/invites', { ...f, nameHint: f.nameHint || null }),
    onSuccess: (r) => { setCreated(r); qc.invalidateQueries({ queryKey: ['staff-invites'] }); },
    onError: (e) => { setErrs(fieldErrors(e)); setErr(e); },
  });
  const url = created?.link ? `${location.origin}${created.link}` : '';
  if (created) {
    return (
      <Modal title="Einladung verschickt" onClose={onClose} footer={<button className="btn btn--primary" onClick={onClose}>Fertig</button>}>
        <div className="stack">
          <p><b>{created.email}</b> bekommt eine E-Mail mit dem Link. Sie können ihn auch selbst weitergeben (z. B. per Messenger):</p>
          <div className="row" style={{ gap: 8 }}>
            <input className="input grow" readOnly value={url} onFocus={(e) => e.target.select()} />
            <button className="btn" onClick={() => void navigator.clipboard.writeText(url)}>Kopieren</button>
          </div>
          <p className="subtle">Gültig bis {dateShort(created.expiresAt)}, nur einmal und nur für diese E-Mail-Adresse.</p>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title="Mitarbeiter:in einladen" onClose={onClose} footer={<><button className="btn btn--ghost" onClick={onClose}>Abbrechen</button><button className="btn btn--primary" form="invite-form" disabled={m.isPending}>Einladung senden</button></>}>
      <form id="invite-form" className="stack" onSubmit={(e) => { e.preventDefault(); setErr(null); m.mutate(); }}>
        {!!err && !Object.keys(errs).length && <ErrorBox error={err} />}
        <Field label="E-Mail" error={errs.email}>{(id) => <input id={id} className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required autoComplete="off" />}</Field>
        <Field label="Name (optional)" hint="Für die Anrede in der E-Mail">{(id) => <input id={id} className="input" value={f.nameHint} onChange={(e) => setF({ ...f, nameHint: e.target.value })} />}</Field>
        <Field label="Rolle">{(id) => (
          <select id={id} className="select" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as typeof f.role })}>
            <option value="manager">{ROLE_LABEL.manager}</option><option value="caretaker">{ROLE_LABEL.caretaker}</option><option value="admin">{ROLE_LABEL.admin}</option>
          </select>
        )}</Field>
        <p className="subtle">Die Person legt ihr Passwort selbst fest. Nutzt Ihre Verwaltung SSO (Einstellungen → Firmenanmeldung), kann sie sich auch direkt mit dem Firmenkonto anmelden.</p>
        <button type="button" className="btn btn--ghost btn--sm" style={{ alignSelf: 'flex-start' }} onClick={onPassword}>Ohne E-Mail: mit Startpasswort anlegen</button>
      </form>
    </Modal>
  );
}

function CreateWithPassword({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ name: '', email: '', role: 'manager', password: '' });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const gen = () => {
    const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const r = crypto.getRandomValues(new Uint32Array(14));
    setF((x) => ({ ...x, password: Array.from(r, (n) => a[n % a.length]).join('') + '-7' }));
  };
  const m = useMutation({
    mutationFn: () => api.post('/api/members', f),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['members'] }); toast(`${f.name} angelegt – Startpasswort sicher übergeben`); onClose(); },
    onError: (e) => { setErrs(fieldErrors(e)); toast((e as Error).message, 'error'); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); m.mutate(); };
  return (
    <Modal title="Mitarbeiter:in anlegen" onClose={onClose} footer={<><button className="btn btn--ghost" onClick={onClose}>Abbrechen</button><button className="btn btn--primary" form="staff-form" disabled={m.isPending}>Anlegen</button></>}>
      <form id="staff-form" className="stack" onSubmit={submit}>
        <Field label="Name" error={errs.name}>{(id) => <input id={id} className="input" value={f.name} onChange={set('name')} required />}</Field>
        <Field label="E-Mail" error={errs.email}>{(id) => <input id={id} className="input" type="email" value={f.email} onChange={set('email')} required autoComplete="off" />}</Field>
        <Field label="Rolle">{(id) => (
          <select id={id} className="select" value={f.role} onChange={set('role')}>
            <option value="manager">{ROLE_LABEL.manager}</option><option value="caretaker">{ROLE_LABEL.caretaker}</option><option value="admin">{ROLE_LABEL.admin}</option>
          </select>
        )}</Field>
        <Field label="Startpasswort" hint="Persönlich übergeben; kann danach im Profil geändert werden." error={errs.password}>{(id) => (
          <div className="row" style={{ gap: 8 }}>
            <input id={id} className="input mono" value={f.password} onChange={set('password')} required minLength={10} autoComplete="new-password" />
            <button type="button" className="btn" onClick={gen}>Erzeugen</button>
          </div>
        )}</Field>
      </form>
    </Modal>
  );
}
