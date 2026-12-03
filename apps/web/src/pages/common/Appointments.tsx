/**
 * Termine – Mieter:innen: eigene Termine, Zusage/Absage, „In meinen Kalender“ (.ics).
 * Verwaltung: Wochenkalender, Termin planen/ändern/absagen, Antworten im Blick.
 * Antwortseite /termin/:token – funktioniert ohne Anmeldung (Link aus Mail/SMS).
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  APPT_CHANNEL_LABEL,
  CATEGORY_LABEL,
  type AppointmentDTO,
  type ApptCandidateDTO,
  type ApptChannel,
  type ApptLinkDTO,
  type ApptResponse,
  type BuildingDTO,
  type TicketDetailDTO,
} from '@hauslotse/shared';
import { api, ApiError, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { relTime } from '../../lib/format';
import { Empty, ErrorBox, Field, Loading, Modal, Seg, useToast } from '../../ui';

// ------------------------------------------------------------------ Format
const p2 = (n: number) => String(n).padStart(2, '0');
export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
export const fmtDay = (iso: string) => new Date(iso).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
export function fmtRange(a: { startsAt: string; endsAt: string }) {
  const s = new Date(a.startsAt), e = new Date(a.endsAt);
  return sameDay(s, e) ? `${fmtTime(a.startsAt)}–${fmtTime(a.endsAt)} Uhr` : `${fmtTime(a.startsAt)} Uhr bis ${e.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short' })} ${fmtTime(a.endsAt)} Uhr`;
}
function relDay(iso: string) {
  const d = new Date(iso), now = new Date();
  const tomorrow = new Date(now.getTime() + 86400_000);
  if (sameDay(d, now)) return 'Heute';
  if (sameDay(d, tomorrow)) return 'Morgen';
  return null;
}
const isPast = (a: AppointmentDTO | ApptLinkDTO) => new Date(a.endsAt) < new Date();

export function DateTile({ iso, muted }: { iso: string; muted?: boolean }) {
  const d = new Date(iso);
  return (
    <div className={`datetile ${muted ? 'datetile--muted' : ''}`} aria-hidden>
      <span>{d.toLocaleDateString('de-DE', { weekday: 'short' })}</span>
      <b>{d.getDate()}</b>
      <span>{d.toLocaleDateString('de-DE', { month: 'short' })}</span>
    </div>
  );
}

const RESP: Record<ApptResponse, { label: string; cls: string; icon: string }> = {
  pending: { label: 'Antwort offen', cls: 'badge--open', icon: '⏳' },
  accepted: { label: 'Passt', cls: 'badge--done', icon: '✓' },
  declined: { label: 'Passt nicht', cls: 'badge--accent', icon: '✕' },
};
export function ResponseBadge({ r, short }: { r: ApptResponse; short?: boolean }) {
  return <span className={`badge ${RESP[r].cls}`}>{RESP[r].icon}{short ? '' : ` ${RESP[r].label}`}</span>;
}
const CHANNEL_ICON: Record<ApptChannel, string> = { email: '✉️', sms: '💬', none: '🔕' };
export function ChannelHint({ c }: { c: ApptChannel }) {
  return <span className="subtle" title={`Benachrichtigung: ${APPT_CHANNEL_LABEL[c]}`}>{CHANNEL_ICON[c]} {APPT_CHANNEL_LABEL[c]}</span>;
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['appointments'] });
    void qc.invalidateQueries({ queryKey: ['ticket'] });
    void qc.invalidateQueries({ queryKey: ['notifications'] });
  };
}

// ------------------------------------------------------------------ Mieter:innen
export function useMyAppointments() {
  return useQuery({
    queryKey: ['appointments', 'mine'],
    queryFn: () => api.get<AppointmentDTO[]>(`/api/appointments${qs({ from: new Date(Date.now() - 60 * 86400_000).toISOString(), includeCancelled: true })}`),
    refetchInterval: 60_000,
  });
}

/** Antworten (Passt / Passt nicht) – im Portal und auf der Link-Seite gleich bedient */
function RespondBox({ current, onAnswer, busy, initial }: { current: ApptResponse; onAnswer: (a: 'accepted' | 'declined', note: string | null) => void; busy?: boolean; initial?: 'accepted' | 'declined' | null }) {
  const [declining, setDeclining] = useState(initial === 'declined');
  const [note, setNote] = useState('');
  if (declining) {
    return (
      <div className="stack" style={{ ['--gap' as string]: '8px' }}>
        <Field label="Wann würde es Ihnen besser passen?" hint="Optional – hilft der Verwaltung beim neuen Termin">{(id) => (
          <textarea id={id} className="textarea" style={{ minHeight: 64 }} maxLength={500} placeholder="z. B. „Nur nachmittags ab 14 Uhr“" value={note} onChange={(e) => setNote(e.target.value)} />
        )}</Field>
        <div className="row row--wrap">
          <button className="btn btn--primary" disabled={busy} onClick={() => onAnswer('declined', note || null)}>Absage senden</button>
          <button className="btn btn--ghost" onClick={() => setDeclining(false)}>Zurück</button>
        </div>
      </div>
    );
  }
  return (
    <div className="row row--wrap">
      <button className={`btn ${current === 'accepted' ? '' : 'btn--accent'}`} disabled={busy || current === 'accepted'} onClick={() => onAnswer('accepted', null)}>
        {current === 'accepted' ? '✓ Zugesagt' : initial === 'accepted' ? '✓ Ja, passt – bestätigen' : '✓ Passt'}
      </button>
      <button className="btn" disabled={busy} onClick={() => setDeclining(true)}>{current === 'declined' ? 'Hinweis ändern' : 'Passt nicht'}</button>
    </div>
  );
}

export function TenantAppointmentCard({ a, compact }: { a: AppointmentDTO; compact?: boolean }) {
  const inval = useInvalidate();
  const toast = useToast();
  const respond = useMutation({
    mutationFn: (v: { answer: 'accepted' | 'declined'; note: string | null }) => api.post<AppointmentDTO>(`/api/appointments/${a.id}/respond`, v),
    onSuccess: (r) => { inval(); toast(r.myResponse === 'accepted' ? 'Danke – die Verwaltung weiß Bescheid' : 'Absage gesendet – die Verwaltung meldet sich'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const past = isPast(a);
  const cancelled = a.status === 'cancelled';
  const rel = relDay(a.startsAt);
  return (
    <article className={`card appt ${cancelled || past ? 'appt--muted' : ''}`}>
      <div className="row row--top" style={{ gap: 14 }}>
        <DateTile iso={a.startsAt} muted={cancelled || past} />
        <div className="grow stack" style={{ ['--gap' as string]: '4px' }}>
          <div className="row row--wrap" style={{ gap: 6 }}>
            {cancelled ? <span className="badge">Abgesagt</span> : past ? <span className="badge">Vorbei</span> : rel && <span className="badge badge--accent">{rel}</span>}
            {!cancelled && !past && a.needsConfirmation && <ResponseBadge r={a.myResponse!} />}
          </div>
          <h3 style={cancelled ? { textDecoration: 'line-through' } : undefined}>{a.title}</h3>
          <div className="subtle">{fmtDay(a.startsAt)} · {fmtRange(a)}</div>
          <div className="subtle">📍 {a.address}{a.unitLabel ? ` · ${a.unitLabel}` : ''}</div>
          {a.contractor && <div className="subtle">🔧 {a.contractor}</div>}
          {a.note && !compact && <div className="appt__note">{a.note}</div>}
          {a.myResponse === 'declined' && a.myResponseNote && <div className="subtle">Ihr Hinweis: „{a.myResponseNote}“</div>}
        </div>
      </div>
      {!cancelled && !past && (
        <div className="appt__actions">
          {a.needsConfirmation && <RespondBox current={a.myResponse!} busy={respond.isPending} onAnswer={(answer, note) => respond.mutate({ answer, note })} />}
          <div className="row row--wrap">
            <a className="btn btn--sm" href={`/api/appointments/${a.id}/ics`} download>📅 In meinen Kalender</a>
            {a.ticketId && <Link className="btn btn--sm btn--ghost" to={`/tickets/${a.ticketId}`}>Zur Meldung →</Link>}
          </div>
        </div>
      )}
    </article>
  );
}

export function TenantAppointmentsPage() {
  const { me } = useAuth();
  const q = useMyAppointments();
  const list = q.data ?? [];
  const upcoming = list.filter((a) => !isPast(a) && a.status === 'planned');
  const other = list.filter((a) => isPast(a) || a.status === 'cancelled').reverse();
  const ch = me!.user.apptChannel;
  return (
    <div className="page page--narrow stack" style={{ ['--gap' as string]: '16px' }}>
      <div>
        <h1>Termine</h1>
        <p className="muted" style={{ marginTop: 6 }}>Handwerker- und Wartungstermine für Ihre Wohnung und Ihr Haus.</p>
      </div>
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : upcoming.length === 0 ? (
        <div className="card"><Empty icon="📅" title="Keine anstehenden Termine">Sobald die Hausverwaltung einen Termin mit Ihnen plant, erscheint er hier.</Empty></div>
      ) : (
        <div className="stack">{upcoming.map((a) => <TenantAppointmentCard key={a.id} a={a} />)}</div>
      )}
      {upcoming.length > 1 && (
        <a className="btn btn--block" href="/api/appointments/export.ics" download>📅 Alle Termine in meinen Kalender übernehmen</a>
      )}
      <div className="card card--flat stack" style={{ ['--gap' as string]: '6px' }}>
        <b>So landen Termine in Ihrem Kalender</b>
        <span className="subtle">Tippen Sie auf „In meinen Kalender“. Auf dem iPhone erscheint „Hinzufügen“, auf Android und in Outlook öffnet sich der Kalender. Ändert sich ein Termin, laden Sie ihn einfach erneut – der Eintrag wird aktualisiert.</span>
        <span className="subtle">Benachrichtigung über neue Termine: <b>{APPT_CHANNEL_LABEL[ch]}</b> · <Link to="/profile">ändern</Link></span>
      </div>
      {other.length > 0 && (
        <section className="stack">
          <div className="section-title">Vergangen & abgesagt</div>
          {other.slice(0, 10).map((a) => <TenantAppointmentCard key={a.id} a={a} compact />)}
        </section>
      )}
    </div>
  );
}

/** Nächster Termin auf der Startseite */
export function NextAppointment() {
  const q = useMyAppointments();
  const next = (q.data ?? []).filter((a) => !isPast(a) && a.status === 'planned');
  if (!next.length) return null;
  const open = next.filter((a) => a.needsConfirmation && a.myResponse === 'pending').length;
  return (
    <section className="stack">
      <div className="row row--between">
        <div className="section-title" style={{ margin: '6px 0 0' }}>📅 {open ? `${open === 1 ? 'Ein Termin wartet' : `${open} Termine warten`} auf Ihre Antwort` : 'Ihr nächster Termin'}</div>
        <Link to="/termine" className="subtle">Alle →</Link>
      </div>
      <TenantAppointmentCard a={next.find((a) => a.needsConfirmation && a.myResponse === 'pending') ?? next[0]!} compact />
    </section>
  );
}

/** Termine zu einem Ticket (Mieter-Ansicht) */
export function TenantTicketAppointments({ ticketId }: { ticketId: string }) {
  const q = useQuery({ queryKey: ['appointments', 'ticket', ticketId], queryFn: () => api.get<AppointmentDTO[]>(`/api/appointments?ticketId=${ticketId}`) });
  const list = (q.data ?? []).filter((a) => !isPast(a));
  if (!list.length) return null;
  return <div className="stack">{list.map((a) => <TenantAppointmentCard key={a.id} a={a} compact />)}</div>;
}

// ------------------------------------------------------------------ Antwortseite (Link aus Mail/SMS)
export function ApptLinkPage() {
  const { token } = useParams();
  const [sp] = useSearchParams();
  const initial = sp.get('a') === 'yes' ? 'accepted' : sp.get('a') === 'no' ? 'declined' : null;
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['appt-link', token], queryFn: () => api.get<ApptLinkDTO>(`/api/appt-link/${token}`), retry: false });
  const [err, setErr] = useState<string | null>(null);
  const respond = useMutation({
    mutationFn: (v: { answer: 'accepted' | 'declined'; note: string | null }) => api.post<ApptLinkDTO>(`/api/appt-link/${token}`, v),
    onSuccess: (d) => { setErr(null); qc.setQueryData(['appt-link', token], d); },
    onError: (e) => setErr((e as Error).message),
  });
  const a = q.data;
  const done = respond.isSuccess && a;
  return (
    <div className="linkpage">
      <div className="linkpage__box stack" style={{ ['--gap' as string]: '16px' }}>
        <div className="brand"><img src="/icon.svg" alt="" />Hauslotse{a && <small style={{ marginLeft: 6 }}>{a.orgName}</small>}</div>
        {q.isLoading ? <Loading /> : !a ? (
          <div className="stack">
            <h1 style={{ fontSize: 24 }}>Link nicht mehr gültig</h1>
            <p className="muted">{q.error instanceof ApiError ? q.error.message : 'Dieser Link ist ungültig oder abgelaufen.'}</p>
            <Link to="/" className="btn">Zum Portal</Link>
          </div>
        ) : (
          <>
            <div>
              <div className="muted">Guten Tag {a.name},</div>
              <h1 style={{ fontSize: 26, marginTop: 4 }}>{a.status === 'cancelled' ? 'Dieser Termin ist abgesagt' : a.past ? 'Dieser Termin ist vorbei' : done ? (a.response === 'accepted' ? 'Termin bestätigt' : 'Ihre Absage ist angekommen') : a.needsConfirmation ? 'Passt Ihnen dieser Termin?' : 'Ihr Termin'}</h1>
            </div>
            <div className="card row row--top" style={{ gap: 14 }}>
              <DateTile iso={a.startsAt} muted={a.status === 'cancelled' || a.past} />
              <div className="stack grow" style={{ ['--gap' as string]: '4px' }}>
                <h3 style={a.status === 'cancelled' ? { textDecoration: 'line-through' } : undefined}>{a.title}</h3>
                <div className="subtle">{fmtDay(a.startsAt)} · {fmtRange(a)}</div>
                <div className="subtle">📍 {a.address}{a.unitLabel ? ` · ${a.unitLabel}` : ''}</div>
                {a.contractor && <div className="subtle">🔧 {a.contractor}</div>}
                {a.note && <div className="appt__note">{a.note}</div>}
              </div>
            </div>
            {done && (
              <div className={`banner ${a.response === 'accepted' ? 'banner--ok' : 'banner--warn'}`}>
                <span className="banner__icon">{a.response === 'accepted' ? '✓' : '✉️'}</span>
                <div><b>{a.response === 'accepted' ? 'Danke – Ihre Zusage ist angekommen.' : 'Danke – die Hausverwaltung meldet sich mit einem neuen Termin.'}</b><div className="subtle">Sie können dieses Fenster schließen.</div></div>
              </div>
            )}
            {err && <div className="banner banner--danger"><span className="banner__icon">!</span><div>{err}</div></div>}
            {a.status === 'planned' && !a.past && (
              <>
                {a.needsConfirmation && !done && (
                  <div className="stack" style={{ ['--gap' as string]: '8px' }}>
                    {a.response !== 'pending' && <div>Ihre bisherige Antwort: <ResponseBadge r={a.response} />{a.responseNote ? <span className="subtle"> „{a.responseNote}“</span> : null}</div>}
                    <RespondBox current={a.response} initial={initial} busy={respond.isPending} onAnswer={(answer, note) => respond.mutate({ answer, note })} />
                  </div>
                )}
                {!a.needsConfirmation && <p className="muted">Bitte sorgen Sie dafür, dass die Wohnung bzw. der betroffene Bereich zugänglich ist. Passt es gar nicht? Melden Sie sich bitte bei der Hausverwaltung.</p>}
                <a className="btn btn--block" href={`/api/appt-link/${token}/ics`} download>📅 In meinen Kalender übernehmen</a>
              </>
            )}
            {a.emergencyPhone && <div className="subtle">Notfall (Wasser, Gas, Strom): <a href={`tel:${a.emergencyPhone}`}>{a.emergencyPhone}</a></div>}
            <div className="subtle">Alle Termine und Meldungen finden Sie auch im <Link to="/termine">Mieterportal</Link>.</div>
          </>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Verwaltung: Planen & Ändern
interface PlannerProps {
  ticket?: Pick<TicketDetailDTO, 'id' | 'title' | 'publicTitle' | 'category' | 'contractor' | 'buildingId' | 'buildingName'>;
  appt?: AppointmentDTO;
  defaultStart?: Date;
  onClose: () => void;
}

const localDate = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const localTime = (d: Date) => `${p2(d.getHours())}:${p2(d.getMinutes())}`;
function nextWorkday9() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d;
}

export function ApptPlanner({ ticket, appt, defaultStart, onClose }: PlannerProps) {
  const toast = useToast();
  const inval = useInvalidate();
  const start0 = appt ? new Date(appt.startsAt) : defaultStart ?? nextWorkday9();
  const end0 = appt ? new Date(appt.endsAt) : new Date(start0.getTime() + 3 * 3600_000);
  const [buildingId, setBuildingId] = useState(appt?.buildingId ?? ticket?.buildingId ?? '');
  const [title, setTitle] = useState(appt?.title ?? (ticket ? ticket.publicTitle ?? `${CATEGORY_LABEL[ticket.category]}: Reparatur` : ''));
  const [contractor, setContractor] = useState(appt?.contractor ?? ticket?.contractor ?? '');
  const [note, setNote] = useState(appt?.note ?? '');
  const [day, setDay] = useState(localDate(start0));
  const [from, setFrom] = useState(localTime(start0));
  const [to, setTo] = useState(localTime(end0));
  const [mode, setMode] = useState<'ask' | 'info'>(appt && !appt.needsConfirmation ? 'info' : 'ask');
  const [notify, setNotify] = useState(true);
  const initialSel = useMemo(() => new Set(appt?.participants?.map((p) => p.userId) ?? []), [appt]);
  const [sel, setSel] = useState<Set<string> | null>(appt ? initialSel : null);
  const buildings = useQuery({ queryKey: ['buildings'], queryFn: () => api.get<BuildingDTO[]>('/api/buildings'), enabled: !ticket && !appt });
  const cand = useQuery({
    queryKey: ['appt-candidates', ticket?.id ?? null, buildingId],
    queryFn: () => api.get<ApptCandidateDTO[]>(`/api/appointments/candidates${qs(ticket ? { ticketId: ticket.id } : { buildingId })}`),
    enabled: !!ticket || !!buildingId,
  });
  // Vorauswahl: Melder:in, Wohnung, „betrifft mich auch“
  const selected = sel ?? new Set((cand.data ?? []).filter((c) => c.reasons.length > 0).map((c) => c.userId));
  const toggle = (id: string) => { const n = new Set(selected); if (n.has(id)) n.delete(id); else n.add(id); setSel(n); };

  const startsAt = day && from ? new Date(`${day}T${from}`) : null;
  const endsAt = day && to ? new Date(`${day}T${to}`) : null;
  const timeErr = startsAt && endsAt && endsAt <= startsAt ? 'Ende muss nach dem Beginn liegen' : null;
  const noChannel = (cand.data ?? []).filter((c) => selected.has(c.userId) && c.channel === 'none');

  const save = useMutation({
    mutationFn: () => {
      const base = { title, contractor: contractor || null, note: note || null, startsAt: startsAt!.toISOString(), endsAt: endsAt!.toISOString(), needsConfirmation: mode === 'ask', notify };
      if (appt) {
        const ids = [...selected];
        return api.patch<AppointmentDTO>(`/api/appointments/${appt.id}`, {
          ...base,
          addParticipantIds: ids.filter((x) => !initialSel.has(x)),
          removeParticipantIds: [...initialSel].filter((x) => !selected.has(x)),
        });
      }
      return api.post<AppointmentDTO>('/api/appointments', { ...base, ticketId: ticket?.id ?? null, buildingId: ticket ? null : buildingId, participantIds: [...selected] });
    },
    onSuccess: () => {
      inval();
      toast(appt ? 'Termin geändert' : selected.size ? (notify ? `Termin geplant – ${selected.size} ${selected.size === 1 ? 'Person wird' : 'Personen werden'} benachrichtigt` : 'Termin geplant') : 'Termin eingetragen');
      onClose();
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  const canSave = !!title.trim() && !!startsAt && !!endsAt && !timeErr && (!!ticket || !!buildingId);
  return (
    <Modal
      wide
      title={appt ? 'Termin ändern' : 'Termin planen'}
      onClose={onClose}
      footer={<>
        <label className="row" style={{ gap: 8, marginRight: 'auto' }}><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> {appt ? 'Betroffene über Änderungen informieren' : 'Betroffene jetzt benachrichtigen'}</label>
        <button className="btn btn--ghost" onClick={onClose}>Abbrechen</button>
        <button className="btn btn--primary" disabled={!canSave || save.isPending} onClick={() => save.mutate()}>{appt ? 'Speichern' : mode === 'ask' ? 'Termin anfragen' : 'Termin eintragen'}</button>
      </>}
    >
      <div className="stack" style={{ ['--gap' as string]: '14px' }}>
        {ticket && <div className="subtle">Zu Ticket: <b>{ticket.title}</b> · {ticket.buildingName}</div>}
        {!ticket && !appt && (
          <Field label="Haus">{(id) => (
            <select id={id} className="select" value={buildingId} onChange={(e) => { setBuildingId(e.target.value); setSel(null); }}>
              <option value="">— Haus wählen —</option>
              {buildings.data?.map((b) => <option key={b.id} value={b.id}>{b.name} · {b.address}</option>)}
            </select>
          )}</Field>
        )}
        <div className="grid grid--3">
          <Field label="Tag">{(id) => <input id={id} className="input" type="date" value={day} onChange={(e) => setDay(e.target.value)} required />}</Field>
          <Field label="Von">{(id) => <input id={id} className="input" type="time" step={900} value={from} onChange={(e) => setFrom(e.target.value)} required />}</Field>
          <Field label="Bis" error={timeErr ?? undefined}>{(id) => <input id={id} className="input" type="time" step={900} value={to} onChange={(e) => setTo(e.target.value)} required />}</Field>
        </div>
        <div className="grid grid--2">
          <Field label="Titel" hint="Sehen alle Eingeladenen – neutral, ohne Namen">{(id) => <input id={id} className="input" maxLength={140} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="z. B. Heizung prüfen" />}</Field>
          <Field label="Handwerker / Firma">{(id) => <input id={id} className="input" maxLength={120} value={contractor} onChange={(e) => setContractor(e.target.value)} placeholder="z. B. Wärme & Co. KG" />}</Field>
        </div>
        <Field label="Hinweis an die Mieter:innen" hint="Optional, z. B. „Bitte Heizkörper freiräumen“">{(id) => <textarea id={id} className="textarea" style={{ minHeight: 60 }} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
        <div className="stack" style={{ ['--gap' as string]: '6px' }}>
          <span className="field__label">Art</span>
          <Seg value={mode} onChange={setMode} options={[{ value: 'ask', label: 'Zusage erbitten („Passt / Passt nicht“)' }, { value: 'info', label: 'Nur informieren' }]} />
        </div>
        <div className="stack" style={{ ['--gap' as string]: '6px' }}>
          <span className="field__label">Wer ist betroffen?</span>
          {cand.isLoading ? <div className="skeleton" style={{ height: 50 }} /> : !cand.data?.length ? (
            <span className="subtle">{ticket || buildingId ? 'In diesem Haus sind noch keine Mieter:innen im Portal.' : 'Bitte zuerst ein Haus wählen.'}</span>
          ) : (
            <div className="checklist">
              {cand.data.map((c) => (
                <label key={c.userId} className="checklist__row">
                  <input type="checkbox" checked={selected.has(c.userId)} onChange={() => toggle(c.userId)} />
                  <span className="grow"><b>{c.name}</b>{c.unitLabel && <span className="subtle"> · {c.unitLabel}</span>}
                    {c.reasons.includes('reporter') && <span className="badge badge--accent" style={{ marginLeft: 6 }}>Meldung</span>}
                    {c.reasons.includes('affected') && <span className="badge" style={{ marginLeft: 6 }}>betroffen</span>}
                  </span>
                  <ChannelHint c={c.channel} />
                </label>
              ))}
            </div>
          )}
          {noChannel.length > 0 && <div className="banner banner--warn"><span className="banner__icon">📞</span><div>{noChannel.map((c) => c.name).join(', ')} {noChannel.length === 1 ? 'möchte' : 'möchten'} nur im Portal informiert werden – ggf. kurz anrufen.</div></div>}
        </div>
      </div>
    </Modal>
  );
}

/** Termin-Details für die Verwaltung */
export function ApptStaffModal({ a, onClose }: { a: AppointmentDTO; onClose: () => void }) {
  const toast = useToast();
  const inval = useInvalidate();
  const [edit, setEdit] = useState(false);
  const live = useQuery({ queryKey: ['appointments', 'one', a.id], queryFn: () => api.get<AppointmentDTO>(`/api/appointments/${a.id}`), initialData: a });
  const x = live.data!;
  const cancel = useMutation({
    mutationFn: () => api.post<AppointmentDTO>(`/api/appointments/${x.id}/cancel`, { notify: true }),
    onSuccess: () => { inval(); toast('Termin abgesagt – Betroffene werden informiert'); onClose(); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const nudge = useMutation({
    mutationFn: () => api.post<{ sent: number }>(`/api/appointments/${x.id}/nudge`, {}),
    onSuccess: (r) => { inval(); toast(r.sent ? `Erneut gefragt: ${r.sent}` : 'Alle offenen wurden gerade erst gefragt'); },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  if (edit) return <ApptPlanner appt={x} onClose={() => { setEdit(false); onClose(); }} />;
  const open = x.status === 'planned' && !isPast(x);
  return (
    <Modal
      title={x.title}
      onClose={onClose}
      footer={open ? <>
        <button className="btn btn--danger btn--sm" style={{ marginRight: 'auto' }} disabled={cancel.isPending} onClick={() => window.confirm('Termin absagen? Alle Betroffenen werden informiert.') && cancel.mutate()}>Absagen</button>
        <a className="btn btn--sm" href={`/api/appointments/${x.id}/ics`} download>📅 .ics</a>
        <button className="btn btn--primary btn--sm" onClick={() => setEdit(true)}>Ändern</button>
      </> : undefined}
    >
      <div className="stack" style={{ ['--gap' as string]: '12px' }}>
        <div className="row row--top" style={{ gap: 14 }}>
          <DateTile iso={x.startsAt} muted={!open} />
          <div className="stack grow" style={{ ['--gap' as string]: '4px' }}>
            {x.status === 'cancelled' && <span className="badge">Abgesagt</span>}
            <div><b>{fmtDay(x.startsAt)}</b> · {fmtRange(x)}</div>
            <div className="subtle">📍 {x.buildingName} · {x.address}</div>
            {x.contractor && <div className="subtle">🔧 {x.contractor}</div>}
            {x.ticketId && <Link className="subtle" to={`/tickets/${x.ticketId}`} onClick={onClose}>🎫 Ticket #{x.ticketNumber} öffnen</Link>}
            {x.note && <div className="appt__note">{x.note}</div>}
            <div className="subtle" style={{ fontSize: 12 }}>{x.needsConfirmation ? 'Zusage erbeten' : 'Nur zur Information'}{x.createdByName ? ` · geplant von ${x.createdByName}` : ''}{x.sequence ? ` · ${x.sequence}× geändert` : ''}</div>
          </div>
        </div>
        <div className="row row--between">
          <h3>Betroffene ({x.participants!.length})</h3>
          {open && x.needsConfirmation && x.counts!.pending > 0 && <button className="btn btn--sm" disabled={nudge.isPending} onClick={() => nudge.mutate()}>Offene nochmal fragen</button>}
        </div>
        {x.participants!.length === 0 ? <span className="subtle">Niemand eingeladen – interner Termin.</span> : (
          <div className="list">
            {x.participants!.map((p) => (
              <div key={p.userId} className="list__item">
                <div className="grow">
                  <div className="list__title">{p.name}{p.unitLabel ? ` · ${p.unitLabel}` : ''}</div>
                  <div className="list__meta">
                    <ChannelHint c={p.channel} />
                    {p.respondedAt && <span>{p.responseVia === 'link' ? 'per Link' : 'im Portal'} {relTime(p.respondedAt)}</span>}
                    {p.remindedAt && <span>erinnert</span>}
                    {p.phone && <a href={`tel:${p.phone}`}>📞 {p.phone}</a>}
                  </div>
                  {p.responseNote && <div className="subtle">„{p.responseNote}“</div>}
                </div>
                {x.needsConfirmation && <ResponseBadge r={p.response} />}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Termine-Karte im Ticket (Verwaltung) */
export function StaffTicketAppointments({ t }: { t: TicketDetailDTO }) {
  const q = useQuery({ queryKey: ['appointments', 'ticket', t.id], queryFn: () => api.get<AppointmentDTO[]>(`/api/appointments?ticketId=${t.id}&includeCancelled=true`) });
  const [plan, setPlan] = useState(false);
  const [open, setOpen] = useState<AppointmentDTO | null>(null);
  const list = q.data ?? [];
  const active = list.filter((a) => a.status === 'planned');
  return (
    <div className="card stack">
      <div className="row row--between"><h3>Termine</h3><button className="btn btn--sm btn--primary" onClick={() => setPlan(true)}>+ Termin</button></div>
      {active.length === 0 && <span className="subtle">Noch kein Termin. Nach dem Telefonat mit dem Handwerker hier eintragen – Betroffene werden gefragt, ob es passt.</span>}
      {list.map((a) => (
        <button key={a.id} className="apptrow" onClick={() => setOpen(a)}>
          <DateTile iso={a.startsAt} muted={a.status === 'cancelled' || isPast(a)} />
          <span className="grow" style={{ textAlign: 'left' }}>
            <b style={a.status === 'cancelled' ? { textDecoration: 'line-through' } : undefined}>{fmtRange(a)}</b>
            <span className="subtle" style={{ display: 'block' }}>{a.contractor ?? a.title}</span>
            {a.status === 'planned' && a.needsConfirmation && a.participants!.length > 0 && (
              <span className="row" style={{ gap: 4, marginTop: 4 }}>
                {a.counts!.accepted > 0 && <span className="badge badge--done">✓ {a.counts!.accepted}</span>}
                {a.counts!.declined > 0 && <span className="badge badge--accent">✕ {a.counts!.declined}</span>}
                {a.counts!.pending > 0 && <span className="badge badge--open">⏳ {a.counts!.pending}</span>}
              </span>
            )}
          </span>
        </button>
      ))}
      {plan && <ApptPlanner ticket={t} onClose={() => setPlan(false)} />}
      {open && <ApptStaffModal a={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ Verwaltung: Wochenkalender
const HOURS = Array.from({ length: 13 }, (_, i) => 7 + i); // 7–19 Uhr
function weekStart(d: Date) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}
function tone(a: AppointmentDTO) {
  if (a.status === 'cancelled') return 'ev--cancelled';
  if (!a.needsConfirmation || !a.participants!.length) return 'ev--info';
  if (a.counts!.declined) return 'ev--declined';
  if (a.counts!.pending) return 'ev--pending';
  return 'ev--ok';
}

export function StaffCalendarPage() {
  const [start, setStart] = useState(() => weekStart(new Date()));
  const [buildingId, setBuildingId] = useState('');
  const [open, setOpen] = useState<AppointmentDTO | null>(null);
  const [plan, setPlan] = useState<Date | null>(null);
  const end = new Date(start.getTime() + 7 * 86400_000);
  const buildings = useQuery({ queryKey: ['buildings'], queryFn: () => api.get<BuildingDTO[]>('/api/buildings') });
  const q = useQuery({
    queryKey: ['appointments', 'week', start.toISOString(), buildingId],
    queryFn: () => api.get<AppointmentDTO[]>(`/api/appointments${qs({ from: start.toISOString(), to: end.toISOString(), includeCancelled: true, buildingId: buildingId || undefined })}`),
  });
  const days = Array.from({ length: 7 }, (_, i) => new Date(start.getTime() + i * 86400_000));
  const list = q.data ?? [];
  const showWeekend = list.some((a) => [0, 6].includes(new Date(a.startsAt).getDay()));
  const visible = showWeekend ? days : days.slice(0, 5);
  const today = new Date();
  const kw = (() => { const d = new Date(Date.UTC(start.getFullYear(), start.getMonth(), start.getDate() + 3)); const y = new Date(Date.UTC(d.getUTCFullYear(), 0, 4)); return 1 + Math.round(((+d - +y) / 86400_000 - 3 + ((y.getUTCDay() + 6) % 7)) / 7); })();
  const pending = list.filter((a) => a.status === 'planned' && a.counts!.pending > 0 && a.needsConfirmation).length;
  const declined = list.filter((a) => a.status === 'planned' && a.counts!.declined > 0).length;
  const exportUrl = `/api/appointments/export.ics${qs({ buildingId: buildingId || undefined })}`;

  const byDay = (d: Date) => list.filter((a) => sameDay(new Date(a.startsAt), d));
  return (
    <div className="page stack" style={{ ['--gap' as string]: '16px' }}>
      <div className="page__head row row--between row--wrap">
        <div>
          <h1>Kalender</h1>
          <p className="muted" style={{ marginTop: 4 }}>Wer kommt wann wohin – mit den Antworten der Mieter:innen.</p>
        </div>
        <div className="row row--wrap">
          <a className="btn btn--sm" href={exportUrl} download title="Für Outlook, Google oder Apple Kalender">📅 Export (.ics)</a>
          <button className="btn btn--primary" onClick={() => setPlan(nextWorkday9())}>+ Termin</button>
        </div>
      </div>
      <div className="row row--wrap row--between">
        <div className="row">
          <button className="btn btn--sm" aria-label="Vorige Woche" onClick={() => setStart(new Date(start.getTime() - 7 * 86400_000))}>←</button>
          <button className="btn btn--sm" onClick={() => setStart(weekStart(new Date()))}>Heute</button>
          <button className="btn btn--sm" aria-label="Nächste Woche" onClick={() => setStart(new Date(start.getTime() + 7 * 86400_000))}>→</button>
          <b style={{ marginLeft: 6 }}>KW {kw} · {start.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })} – {new Date(end.getTime() - 1).toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: 'numeric' })}</b>
        </div>
        <div className="row row--wrap">
          {pending > 0 && <span className="badge badge--open">⏳ {pending} mit offenen Antworten</span>}
          {declined > 0 && <span className="badge badge--accent">✕ {declined} mit Absagen</span>}
          <select className="select input--sm" style={{ width: 'auto' }} value={buildingId} onChange={(e) => setBuildingId(e.target.value)} aria-label="Haus filtern">
            <option value="">Alle Häuser</option>
            {buildings.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>
      </div>
      {q.error && <ErrorBox error={q.error} />}

      <div className="card wk" style={{ ['--days' as string]: visible.length }}>
        <div className="wk__corner" />
        {visible.map((d) => (
          <div key={d.toISOString()} className={`wk__day ${sameDay(d, today) ? 'wk__day--today' : ''}`}>
            {d.toLocaleDateString('de-DE', { weekday: 'short' })} <b>{d.getDate()}.</b>
          </div>
        ))}
        <div className="wk__hours">{HOURS.map((h) => <div key={h}>{h}:00</div>)}</div>
        {visible.map((d) => (
          <div key={d.toISOString()} className="wk__col" onDoubleClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const h = Math.max(7, Math.min(18, 7 + Math.floor(((e.clientY - rect.top) / rect.height) * HOURS.length)));
            const s = new Date(d); s.setHours(h, 0, 0, 0); setPlan(s);
          }}>
            {byDay(d).map((a) => {
              const s = new Date(a.startsAt), e = new Date(a.endsAt);
              const top = Math.max(0, (s.getHours() + s.getMinutes() / 60 - 7) / HOURS.length) * 100;
              const endH = sameDay(s, e) ? e.getHours() + e.getMinutes() / 60 : 20;
              const h = Math.max(4, ((Math.min(20, endH) - Math.max(7, s.getHours() + s.getMinutes() / 60)) / HOURS.length) * 100);
              return (
                <button key={a.id} className={`ev ${tone(a)}`} style={{ top: `${top}%`, height: `${h}%` }} onClick={() => setOpen(a)} title={`${a.title} · ${fmtRange(a)}`}>
                  <b>{fmtTime(a.startsAt)} {a.contractor ?? a.title}</b>
                  <span>{a.buildingName}</span>
                  {a.participants!.length > 0 && <span>{a.needsConfirmation ? `✓${a.counts!.accepted} ✕${a.counts!.declined} ⏳${a.counts!.pending}` : `${a.participants!.length} informiert`}</span>}
                </button>
              );
            })}
          </div>
        ))}
      </div>

      {/* Handy: Liste nach Tagen */}
      <div className="wk-list stack">
        {days.filter((d) => byDay(d).length).length === 0 && !q.isLoading && <div className="card"><Empty icon="📅" title="Keine Termine in dieser Woche" /></div>}
        {days.map((d) => byDay(d).length > 0 && (
          <div key={d.toISOString()} className="stack" style={{ ['--gap' as string]: '6px' }}>
            <div className="section-title">{d.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })}</div>
            {byDay(d).map((a) => (
              <button key={a.id} className={`card apptrow ev-list ${tone(a)}`} onClick={() => setOpen(a)}>
                <span className="grow" style={{ textAlign: 'left' }}>
                  <b>{fmtRange(a)} · {a.contractor ?? a.title}</b>
                  <span className="subtle" style={{ display: 'block' }}>{a.title} · {a.buildingName}</span>
                </span>
                {a.status === 'cancelled' ? <span className="badge">abgesagt</span> : a.needsConfirmation && a.participants!.length > 0 && <span className="badge">✓{a.counts!.accepted} ⏳{a.counts!.pending}{a.counts!.declined ? ` ✕${a.counts!.declined}` : ''}</span>}
              </button>
            ))}
          </div>
        ))}
      </div>
      <Legend />
      {open && <ApptStaffModal a={open} onClose={() => setOpen(null)} />}
      {plan && <ApptPlanner defaultStart={plan} onClose={() => setPlan(null)} />}
    </div>
  );
}

function Legend(): ReactNode {
  return (
    <div className="row row--wrap subtle" style={{ gap: 14, fontSize: 13 }}>
      <span><i className="lg ev--ok" /> alle haben zugesagt</span>
      <span><i className="lg ev--pending" /> Antworten offen</span>
      <span><i className="lg ev--declined" /> mindestens eine Absage</span>
      <span><i className="lg ev--info" /> nur Info / intern</span>
      <span className="only-desktop">Doppelklick in eine Spalte plant einen neuen Termin.</span>
    </div>
  );
}
