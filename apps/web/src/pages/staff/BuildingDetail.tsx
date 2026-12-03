import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { CATEGORY_ICON, COMMON_AREA_LABEL, type BoardPostDTO, type BuildingDTO, type InviteDTO, type TicketDTO, type UnitDTO } from '@hauslotse/shared';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { dateLong, dateShort, floorLabel, relTime } from '../../lib/format';
import { Empty, ErrorBox, Field, Loading, Modal, PriorityBadge, Seg, StatusBadge, useConfirm, useToast } from '../../ui';
import { PostCard } from '../common/Board';
import { BuildingForm } from './Buildings';

type Tab = 'units' | 'tickets' | 'board' | 'info';

export function BuildingDetail() {
  const { id } = useParams<{ id: string }>();
  const { canManage, me } = useAuth();
  const [tab, setTab] = useState<Tab>('units');
  const [editing, setEditing] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const nav = useNavigate();
  const b = useQuery({ queryKey: ['building', id], queryFn: () => api.get<BuildingDTO>(`/api/buildings/${id}`), refetchInterval: (q) => (q.state.data && (q.state.data.lat == null || !q.state.data.hasContext) ? 6000 : false) });
  const enrich = useMutation({
    mutationFn: () => api.post(`/api/buildings/${id}/enrich`),
    onSuccess: () => toast('Koordinaten & Umgebung werden neu geladen …'),
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const del = useMutation({
    mutationFn: () => api.del(`/api/buildings/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['buildings'] });
      toast('Haus gelöscht');
      nav('/buildings');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  if (b.isLoading) return <Loading />;
  if (b.error) return <div className="page"><ErrorBox error={b.error} /></div>;
  const h = b.data!;

  return (
    <div className="page">
      <div className="page__head">
        <div>
          <Link to="/buildings" className="subtle">← Häuser</Link>
          <h1 style={{ marginTop: 4 }}>{h.name}</h1>
          <p className="muted">{h.address}{h.yearBuilt ? ` · Bj. ${h.yearBuilt}` : ''}{h.floorsAboveGround ? ` · ${h.floorsAboveGround} Geschosse` : ''}</p>
        </div>
        <div className="row row--wrap">
          <Link to={`/house/${h.id}`} className="btn">🧊 3D-Zwilling</Link>
          <Link to={`/board?new=1&building=${h.id}`} className="btn">📌 Aushang</Link>
          {canManage && <button className="btn" onClick={() => setEditing(true)}>Bearbeiten</button>}
        </div>
      </div>

      {h.lat == null && (
        <div className="banner banner--warn" style={{ marginBottom: 14 }}>
          <span className="banner__icon">📍</span>
          <div className="grow">Koordinaten werden per OpenStreetMap ermittelt. Klappt das nicht, Koordinaten unter „Bearbeiten“ eintragen.</div>
          {canManage && <button className="btn btn--sm" onClick={() => enrich.mutate()}>Erneut versuchen</button>}
        </div>
      )}

      <div className="filters">
        <Seg<Tab> value={tab} onChange={setTab} label="Bereich" options={[
          { value: 'units', label: '🚪 Wohnungen & Mieter' },
          { value: 'tickets', label: '🎫 Tickets' },
          { value: 'board', label: '📌 Pinnwand' },
          { value: 'info', label: 'ℹ️ Stammdaten' },
        ]} />
      </div>

      {tab === 'units' && <UnitsTab building={h} />}
      {tab === 'tickets' && <TicketsTab buildingId={h.id} />}
      {tab === 'board' && <BoardTab buildingId={h.id} />}
      {tab === 'info' && (
        <div className="grid grid--2">
          <div className="card stack">
            <h3>Stammdaten</h3>
            <dl className="dl">
              <dt>Adresse</dt><dd>{h.address}</dd>
              <dt>Koordinaten</dt><dd className="mono">{h.lat != null ? `${h.lat.toFixed(5)}, ${h.lon!.toFixed(5)}` : '—'}</dd>
              <dt>Geschosse</dt><dd>{h.floorsAboveGround ?? '—'}</dd>
              <dt>Baujahr</dt><dd>{h.yearBuilt ?? '—'}</dd>
              <dt>Notdienst</dt><dd>{h.emergencyPhone ?? me!.organization.emergencyPhone ?? '—'}</dd>
              <dt>3D-Umgebung</dt><dd>{h.hasContext ? '✓ geladen' : 'noch nicht geladen'}</dd>
            </dl>
            {h.notes && <div><div className="field__label">Interne Notizen</div><p style={{ whiteSpace: 'pre-wrap' }}>{h.notes}</p></div>}
          </div>
          {canManage && (
            <div className="card stack">
              <h3>Aktionen</h3>
              <button className="btn" onClick={() => enrich.mutate()} disabled={enrich.isPending}>🌍 Koordinaten & OSM-Umgebung neu laden</button>
              {me!.role === 'admin' && (
                <button className="btn btn--danger" onClick={() => confirm(`„${h.name}“ mit allen Wohnungen, Tickets und Fotos endgültig löschen?`) && del.mutate()}>Haus löschen</button>
              )}
              <p className="subtle">Löschen entfernt alle Daten dieses Hauses unwiderruflich. Mieter verlieren den Zugriff.</p>
            </div>
          )}
        </div>
      )}
      {editing && <BuildingForm building={h} onClose={() => setEditing(false)} />}
    </div>
  );
}

// ------------------------------------------------------------------------------------ Wohnungen

function UnitsTab({ building }: { building: BuildingDTO }) {
  const { canManage } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [bulk, setBulk] = useState(false);
  const [adding, setAdding] = useState(false);
  const [invite, setInvite] = useState<UnitDTO | null>(null);
  const units = useQuery({ queryKey: ['units', building.id], queryFn: () => api.get<UnitDTO[]>(`/api/buildings/${building.id}/units`) });
  const invites = useQuery({ queryKey: ['invites', building.id], queryFn: () => api.get<InviteDTO[]>(`/api/invites${qs({ buildingId: building.id })}`), enabled: canManage });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['units', building.id] });
    qc.invalidateQueries({ queryKey: ['invites', building.id] });
    qc.invalidateQueries({ queryKey: ['buildings'] });
  };
  const end = useMutation({
    mutationFn: (tenancyId: string) => api.post(`/api/tenancies/${tenancyId}/end`, {}),
    onSuccess: () => { refresh(); toast('Auszug eingetragen – Zugriff auf diese Wohnung endet heute'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const revoke = useMutation({
    mutationFn: (inviteId: string) => api.post(`/api/invites/${inviteId}/revoke`, {}),
    onSuccess: () => { refresh(); toast('Einladung widerrufen'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const delUnit = useMutation({
    mutationFn: (unitId: string) => api.del(`/api/units/${unitId}`),
    onSuccess: () => { refresh(); toast('Wohnung entfernt'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  if (units.isLoading) return <Loading />;
  if (units.error) return <ErrorBox error={units.error} />;
  const list = units.data!;
  const open = (invites.data ?? []).filter((i) => !i.usedAt && !i.revokedAt && new Date(i.expiresAt) > new Date());
  const withTenant = list.filter((u) => (u.tenants?.length ?? 0) > 0).length;

  return (
    <div className="stack" style={{ ['--gap' as string]: '14px' }}>
      <div className="row row--between row--wrap">
        <div className="subtle">{list.length} Einheiten · {withTenant} mit Mieter:in im Portal · {open.length} offene Einladungen</div>
        {canManage && (
          <div className="row row--wrap">
            <button className="btn btn--sm" onClick={() => setBulk(true)}>⚡ Wohnungen generieren</button>
            <button className="btn btn--sm" onClick={() => setAdding(true)}>+ Einheit</button>
          </div>
        )}
      </div>
      {list.length === 0 ? (
        <div className="card"><Empty icon="🚪" title="Noch keine Wohnungen">Mit „Wohnungen generieren“ legen Sie z. B. 4 Etagen × 2 Wohnungen in einem Schritt an.</Empty></div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Einheit</th><th>Lage</th><th>Mieter:innen</th><th>Offen</th><th /></tr></thead>
            <tbody>
              {list.map((u) => (
                <tr key={u.id}>
                  <td><b>{u.label}</b>{u.kind !== 'apartment' && <div className="subtle">{{ commercial: 'Gewerbe', parking: 'Stellplatz', storage: 'Lager', apartment: '' }[u.kind]}</div>}</td>
                  <td className="subtle">{floorLabel(u.floor)}{u.position ? ` · ${u.position}` : ''}{u.areaSqm ? ` · ${u.areaSqm} m²` : ''}</td>
                  <td>
                    {(u.tenants ?? []).length === 0 && <span className="subtle">—</span>}
                    {(u.tenants ?? []).map((t) => (
                      <div key={t.tenancyId} className="row" style={{ gap: 8 }}>
                        <span>{t.name}</span>
                        <span className="subtle">seit {dateShort(t.since)}</span>
                        {canManage && <button className="btn btn--ghost btn--sm" title="Auszug eintragen" onClick={() => confirm(`Auszug von ${t.name} aus ${u.label} eintragen? Der Zugriff auf diese Wohnung und ihre Meldungen endet sofort.`) && end.mutate(t.tenancyId)}>Auszug</button>}
                      </div>
                    ))}
                    {(u.pendingInvites ?? 0) > 0 && <div className="subtle">✉️ {u.pendingInvites} Einladung offen</div>}
                  </td>
                  <td>{u.openTickets ? <span className="badge badge--open">{u.openTickets}</span> : <span className="subtle">—</span>}</td>
                  <td className="nowrap" style={{ textAlign: 'right' }}>
                    {canManage && <button className="btn btn--sm btn--primary" onClick={() => setInvite(u)}>Einladen</button>}
                    {canManage && (u.tenants ?? []).length === 0 && !u.openTickets && (
                      <button className="btn btn--sm btn--ghost" aria-label={`${u.label} entfernen`} onClick={() => confirm(`${u.label} entfernen?`) && delUnit.mutate(u.id)}>✕</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canManage && open.length > 0 && (
        <div className="card">
          <div className="card__head"><h3>Offene Einladungen</h3></div>
          <div className="list">
            {open.map((i) => (
              <div key={i.id} className="list__item">
                <div className="list__icon">✉️</div>
                <div className="grow">
                  <div className="list__title">{i.unitLabel}{i.nameHint ? ` · ${i.nameHint}` : ''}</div>
                  <div className="list__meta"><span>gültig bis {dateShort(i.expiresAt)}</span>{i.emailHint && <span>{i.emailHint}</span>}</div>
                </div>
                <button className="btn btn--sm btn--ghost" onClick={() => revoke.mutate(i.id)}>Widerrufen</button>
              </div>
            ))}
          </div>
          <p className="subtle" style={{ marginTop: 8 }}>Codes werden nur als Hash gespeichert. Ging ein Brief verloren: widerrufen und neu einladen.</p>
        </div>
      )}

      {bulk && <BulkUnits buildingId={building.id} floors={building.floorsAboveGround} onClose={() => setBulk(false)} onDone={refresh} />}
      {adding && <AddUnit buildingId={building.id} onClose={() => setAdding(false)} onDone={refresh} />}
      {invite && <InviteDialog unit={invite} building={building} onClose={() => { setInvite(null); refresh(); }} />}
    </div>
  );
}

function BulkUnits({ buildingId, floors: f0, onClose, onDone }: { buildingId: string; floors: number | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [floors, setFloors] = useState(String(f0 ?? 3));
  const [perFloor, setPerFloor] = useState('2');
  const [startFloor, setStartFloor] = useState('0');
  const [prefix, setPrefix] = useState('WE');
  const n = (Number(floors) || 0) * (Number(perFloor) || 0);
  const m = useMutation({
    mutationFn: () => api.post<{ created: number }>(`/api/buildings/${buildingId}/units/bulk`, { floors: Number(floors), perFloor: Number(perFloor), startFloor: Number(startFloor), prefix }),
    onSuccess: (r) => { toast(`${r.created} Wohnungen angelegt`); onDone(); onClose(); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const preview = Array.from({ length: Math.min(n, 6) }, (_, i) => `${prefix} ${String(i + 1).padStart(2, '0')}`);
  return (
    <Modal title="Wohnungen generieren" onClose={onClose} footer={<><button className="btn btn--ghost" onClick={onClose}>Abbrechen</button><button className="btn btn--primary" disabled={!n || m.isPending} onClick={() => m.mutate()}>{n} Wohnungen anlegen</button></>}>
      <div className="stack">
        <div className="row row--top" style={{ gap: 10 }}>
          <div className="grow"><Field label="Etagen">{(id) => <input id={id} className="input" inputMode="numeric" value={floors} onChange={(e) => setFloors(e.target.value)} />}</Field></div>
          <div className="grow"><Field label="Wohnungen pro Etage">{(id) => <input id={id} className="input" inputMode="numeric" value={perFloor} onChange={(e) => setPerFloor(e.target.value)} />}</Field></div>
        </div>
        <div className="row row--top" style={{ gap: 10 }}>
          <div className="grow"><Field label="Unterste Etage" hint="0 = EG, -1 = Souterrain">{(id) => <input id={id} className="input" inputMode="numeric" value={startFloor} onChange={(e) => setStartFloor(e.target.value)} />}</Field></div>
          <div className="grow"><Field label="Präfix">{(id) => <input id={id} className="input" value={prefix} onChange={(e) => setPrefix(e.target.value)} maxLength={10} />}</Field></div>
        </div>
        <p className="subtle">Vorschau: {preview.join(', ')}{n > 6 ? ' …' : ''} – Lage (links/rechts) wird automatisch vergeben. Bereits vorhandene Bezeichnungen werden übersprungen.</p>
      </div>
    </Modal>
  );
}

function AddUnit({ buildingId, onClose, onDone }: { buildingId: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ label: '', floor: '', position: '', areaSqm: '', rooms: '', kind: 'apartment' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const n = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')));
  const m = useMutation({
    mutationFn: () => api.post(`/api/buildings/${buildingId}/units`, { label: f.label, floor: n(f.floor), position: f.position || null, areaSqm: n(f.areaSqm), rooms: n(f.rooms), kind: f.kind }),
    onSuccess: () => { toast('Einheit angelegt'); onDone(); onClose(); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); m.mutate(); };
  return (
    <Modal title="Einheit anlegen" onClose={onClose} footer={<><button className="btn btn--ghost" onClick={onClose}>Abbrechen</button><button className="btn btn--primary" form="unit-form" disabled={m.isPending}>Anlegen</button></>}>
      <form id="unit-form" className="stack" onSubmit={submit}>
        <div className="row row--top" style={{ gap: 10 }}>
          <div className="grow"><Field label="Bezeichnung">{(id) => <input id={id} className="input" value={f.label} onChange={set('label')} required placeholder="z. B. WE 10" />}</Field></div>
          <div className="grow"><Field label="Art">{(id) => (
            <select id={id} className="select" value={f.kind} onChange={set('kind')}>
              <option value="apartment">Wohnung</option><option value="commercial">Gewerbe</option><option value="parking">Stellplatz</option><option value="storage">Lager</option>
            </select>
          )}</Field></div>
        </div>
        <div className="row row--top" style={{ gap: 10 }}>
          <div className="grow"><Field label="Etage" hint="0 = EG">{(id) => <input id={id} className="input" inputMode="numeric" value={f.floor} onChange={set('floor')} />}</Field></div>
          <div className="grow"><Field label="Lage">{(id) => <input id={id} className="input" value={f.position} onChange={set('position')} placeholder="links / rechts" />}</Field></div>
        </div>
        <div className="row row--top" style={{ gap: 10 }}>
          <div className="grow"><Field label="Fläche m²">{(id) => <input id={id} className="input" inputMode="decimal" value={f.areaSqm} onChange={set('areaSqm')} />}</Field></div>
          <div className="grow"><Field label="Zimmer">{(id) => <input id={id} className="input" inputMode="decimal" value={f.rooms} onChange={set('rooms')} />}</Field></div>
        </div>
      </form>
    </Modal>
  );
}

/** Einladung erzeugen → Code + QR + druckfertiger Brief. Der Klartext-Code existiert nur in diesem Dialog. */
function InviteDialog({ unit, building, onClose }: { unit: UnitDTO; building: BuildingDTO; onClose: () => void }) {
  const { me } = useAuth();
  const toast = useToast();
  const [nameHint, setNameHint] = useState('');
  const [emailHint, setEmailHint] = useState('');
  const [validDays, setValidDays] = useState('30');
  const [sendEmail, setSendEmail] = useState(true);
  const [inv, setInv] = useState<InviteDTO | null>(null);
  const [qr, setQr] = useState<string>('');
  const link = inv?.code ? `${window.location.origin}/join/${inv.code}` : '';
  useEffect(() => {
    if (link) QRCode.toDataURL(link, { margin: 1, width: 320, errorCorrectionLevel: 'M' }).then(setQr).catch(() => setQr(''));
  }, [link]);
  const m = useMutation({
    mutationFn: () => api.post<InviteDTO>('/api/invites', { unitId: unit.id, nameHint: nameHint.trim() || null, emailHint: emailHint.trim() || null, validDays: Number(validDays), sendEmail: sendEmail && !!emailHint.trim() }),
    onSuccess: setInv,
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); toast('Link kopiert'); } catch { toast('Kopieren nicht möglich', 'error'); }
  };
  const mailto = inv?.code && emailHint
    ? `mailto:${encodeURIComponent(emailHint)}?subject=${encodeURIComponent(`Ihr Zugang zum Mieterportal – ${building.name}`)}&body=${encodeURIComponent(`Guten Tag${nameHint ? ` ${nameHint}` : ''},\n\nab sofort können Sie Schäden in Ihrer Wohnung (${unit.label}) bequem per Handy melden und sehen, was im Haus los ist.\n\nIhr persönlicher Zugang: ${link}\nCode: ${inv.code}\n\nDer Code ist bis ${dateLong(inv.expiresAt)} gültig und nur einmal verwendbar.\n\nViele Grüße\n${me!.organization.name}`)}`
    : '';

  if (!inv) {
    return (
      <Modal title={`Mieter:in einladen – ${unit.label}`} onClose={onClose} footer={<><button className="btn btn--ghost" onClick={onClose}>Abbrechen</button><button className="btn btn--primary" onClick={() => m.mutate()} disabled={m.isPending}>Einladung erzeugen</button></>}>
        <div className="stack">
          <p className="muted">Sie erhalten einen einmaligen Code mit QR-Code – als Brief zum Drucken oder per E-Mail. Wer ihn einlöst, wird mit <b>{unit.label}</b> verknüpft und sieht nur diese Wohnung und öffentliche Infos des Hauses.</p>
          <Field label="Name (optional)" hint="Nur für die Anrede im Brief">{(id) => <input id={id} className="input" value={nameHint} onChange={(e) => setNameHint(e.target.value)} placeholder="Familie Müller" />}</Field>
          <Field label="E-Mail (optional)" hint="Dann kann Hauslotse die Einladung direkt verschicken">{(id) => <input id={id} className="input" type="email" value={emailHint} onChange={(e) => setEmailHint(e.target.value)} />}</Field>
          {emailHint.trim() && (
            <label className="row" style={{ gap: 10 }}>
              <input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} />
              <span>Einladung sofort per E-Mail an <b>{emailHint.trim()}</b> senden</span>
            </label>
          )}
          <Field label="Gültig für">{(id) => (
            <select id={id} className="select" value={validDays} onChange={(e) => setValidDays(e.target.value)}>
              <option value="14">14 Tage</option><option value="30">30 Tage</option><option value="60">60 Tage</option><option value="120">120 Tage</option>
            </select>
          )}</Field>
        </div>
      </Modal>
    );
  }

  return (
    <Modal wide title="Einladung bereit" onClose={onClose} className="print-area" footer={
      <>
        <button className="btn btn--ghost" onClick={onClose}>Fertig</button>
        <button className="btn" onClick={copy}>🔗 Link kopieren</button>
        {mailto && <a className="btn" href={mailto}>✉️ Per E-Mail</a>}
        <button className="btn btn--primary" onClick={() => window.print()}>🖨 Brief drucken</button>
      </>
    }>
      <div className="banner banner--warn" style={{ marginBottom: 14 }}>
        <span className="banner__icon">🔒</span>
        <div>{sendEmail && emailHint.trim() ? <>Die E-Mail an <b>{emailHint.trim()}</b> ist unterwegs. </> : null}Der Code wird aus Sicherheitsgründen nur jetzt angezeigt. Drucken oder versenden Sie ihn, bevor Sie den Dialog schließen.</div>
      </div>
      <div className="letter">
        <div className="row row--between row--top">
          <div><b>{me!.organization.name}</b><div className="subtle">Hausverwaltung</div></div>
          <div className="subtle">{dateLong(new Date().toISOString())}</div>
        </div>
        <div style={{ margin: '28px 0' }}>
          {nameHint && <div>{nameHint}</div>}
          <div>{unit.label}</div>
          <div>{building.street} {building.houseNumber}</div>
          <div>{building.postalCode} {building.city}</div>
        </div>
        <h2>Ihr Zugang zum digitalen Mieterportal</h2>
        <p>Guten Tag{nameHint ? ` ${nameHint}` : ''},</p>
        <p>ab sofort können Sie Schäden in Ihrer Wohnung oder im Haus <b>direkt mit dem Handy melden – mit Foto</b>. Sie sehen jederzeit, wie der Stand ist, und erfahren als Erste:r von Handwerkerterminen und wichtigen Infos zu Ihrem Haus.</p>
        <div className="row row--top" style={{ gap: 28, margin: '18px 0', flexWrap: 'wrap' }}>
          {qr && <img src={qr} alt="QR-Code zur Anmeldung" className="letter__qr" />}
          <div className="stack" style={{ ['--gap' as string]: '6px' }}>
            <div><b>1.</b> QR-Code mit der Handykamera scannen</div>
            <div><b>2.</b> Oder <span className="mono">{window.location.host}/join</span> öffnen und diesen Code eingeben:</div>
            <div className="letter__code">{inv.code}</div>
            <div><b>3.</b> Name, E-Mail und Passwort festlegen – fertig.</div>
          </div>
        </div>
        <p style={{ fontSize: 12.5, color: '#555' }}>Der Code gilt einmalig bis {dateLong(inv.expiresAt)} und verknüpft Ihr Konto mit {unit.label}. Bitte geben Sie ihn nicht weiter. Ihre Daten werden ausschließlich zur Bearbeitung Ihrer Anliegen verwendet; andere Mieter:innen sehen nie, wer etwas gemeldet hat. Bei Notfällen (Wasser, Gas, Strom) rufen Sie bitte direkt an: {building.emergencyPhone ?? me!.organization.emergencyPhone ?? 'siehe Aushang'}.</p>
        <p>Mit freundlichen Grüßen<br />{me!.organization.name}</p>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------ Tickets & Pinnwand

function TicketsTab({ buildingId }: { buildingId: string }) {
  const [status, setStatus] = useState<'open' | 'all'>('open');
  const q = useQuery({ queryKey: ['tickets', 'building', buildingId, status], queryFn: () => api.get<TicketDTO[]>(`/api/tickets${qs({ buildingId, status, limit: 200 })}`) });
  return (
    <div className="stack">
      <div className="row row--between">
        <Seg value={status} onChange={setStatus} options={[{ value: 'open', label: 'Offen' }, { value: 'all', label: 'Alle' }]} />
        <Link to={`/tickets?buildingId=${buildingId}`} className="subtle">Im Ticket-Eingang öffnen →</Link>
      </div>
      <div className="card">
        {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : q.data!.length === 0 ? <Empty icon="🎉" title="Keine Tickets" /> : (
          <div className="list">
            {q.data!.map((t) => (
              <Link key={t.id} to={`/tickets/${t.id}`} className="list__item">
                <div className="list__icon">{CATEGORY_ICON[t.category]}</div>
                <div className="grow">
                  <div className="list__title">{t.title}</div>
                  <div className="list__meta"><span className="mono">#{t.number}</span><span>{t.unitLabel ?? (t.commonArea ? COMMON_AREA_LABEL[t.commonArea] : '')}</span><span>{t.reporter?.name}</span><span>{relTime(t.createdAt)}</span>{t.isPublic && <span className="badge badge--public">öffentlich</span>}</div>
                </div>
                <div className="stack" style={{ ['--gap' as string]: '4px', alignItems: 'flex-end' }}><StatusBadge status={t.status} /><PriorityBadge priority={t.priority} /></div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function BoardTab({ buildingId }: { buildingId: string }) {
  const q = useQuery({ queryKey: ['board', 'building', buildingId], queryFn: () => api.get<BoardPostDTO[]>(`/api/board${qs({ buildingId })}`) });
  return (
    <div className="stack">
      <div className="row row--between">
        <div className="subtle">Aushänge, die dieses Haus betreffen</div>
        <Link to={`/board?new=1&building=${buildingId}`} className="btn btn--sm btn--primary">+ Neuer Aushang</Link>
      </div>
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : q.data!.length === 0 ? <div className="card"><Empty icon="📌" title="Noch keine Aushänge" /></div> : q.data!.map((p) => <PostCard key={p.id} p={p} />)}
    </div>
  );
}
