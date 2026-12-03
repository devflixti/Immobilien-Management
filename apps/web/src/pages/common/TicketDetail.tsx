import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CATEGORIES,
  CATEGORY_ICON,
  CATEGORY_LABEL,
  COMMENT_VISIBILITY_LABEL,
  COMMON_AREA_LABEL,
  PRIORITIES,
  PRIORITY_LABEL,
  TICKET_STATUS,
  TICKET_STATUS_LABEL,
  TICKET_STATUS_TENANT,
  type CommentVisibility,
  type TicketDetailDTO,
  type TicketStatus,
} from '@hauslotse/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { dateTime, fromLocalInput, relTime, toLocalInput } from '../../lib/format';
import { ErrorBox, Field, Lightbox, Loading, Modal, PhotoPicker, PriorityBadge, Seg, StatusBadge, useToast, type PickedPhoto } from '../../ui';

const EVENT_LABEL: Record<string, string> = {
  created: 'Gemeldet',
  status_changed: 'Status geändert',
  scheduled: 'Termin',
  assigned: 'Zuständigkeit',
  priority_changed: 'Priorität geändert',
  published: 'Für alle Mieter sichtbar gemacht',
  unpublished: 'Nicht mehr öffentlich',
  photos_added: 'Fotos hinzugefügt',
};

export function TicketDetailPage() {
  const { id } = useParams();
  const { staff } = useAuth();
  const q = useQuery({ queryKey: ['ticket', id], queryFn: () => api.get<TicketDetailDTO>(`/api/tickets/${id}`) });
  if (q.isLoading) return <Loading />;
  if (q.error) return <div className="page"><ErrorBox error={q.error} /></div>;
  const t = q.data!;
  return staff ? <StaffTicket t={t} /> : <TenantTicket t={t} />;
}

function where(t: TicketDetailDTO) {
  if (t.commonArea) return COMMON_AREA_LABEL[t.commonArea];
  return [t.unitLabel, t.room].filter(Boolean).join(' · ') || 'Wohnung';
}

// ------------------------------------------------------------------ Gemeinsame Teile
function Photos({ t, onAdd }: { t: TicketDetailDTO; onAdd?: boolean }) {
  const [big, setBig] = useState<string | null>(null);
  const [picked, setPicked] = useState<PickedPhoto[]>([]);
  const qc = useQueryClient();
  const toast = useToast();
  const upload = useMutation({
    mutationFn: () => api.upload<TicketDetailDTO>(`/api/tickets/${t.id}/attachments`, picked.map((p) => p.file)),
    onSuccess: (d) => {
      qc.setQueryData(['ticket', t.id], d);
      setPicked([]);
      toast('Fotos hochgeladen');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  return (
    <div className="stack">
      {t.attachments.length > 0 && (
        <div className="photos">
          {t.attachments.map((a) => (
            <button key={a.id} className="photo" onClick={() => setBig(a.url)} aria-label="Foto vergrößern">
              <img src={a.thumbUrl} alt="" loading="lazy" />
              {a.isPublic && <span className="photo__tag">öffentlich</span>}
            </button>
          ))}
        </div>
      )}
      {onAdd && (
        <>
          <PhotoPicker photos={picked} onChange={setPicked} />
          {picked.length > 0 && <button className="btn btn--primary" disabled={upload.isPending} onClick={() => upload.mutate()}>{upload.isPending ? 'Lädt hoch …' : `${picked.length} Foto(s) hochladen`}</button>}
        </>
      )}
      {big && <Lightbox src={big} onClose={() => setBig(null)} />}
    </div>
  );
}

function Thread({ t, staff }: { t: TicketDetailDTO; staff: boolean }) {
  const [body, setBody] = useState('');
  const [vis, setVis] = useState<CommentVisibility>(staff ? 'reporter' : 'reporter');
  const qc = useQueryClient();
  const toast = useToast();
  const send = useMutation({
    mutationFn: () => api.post<TicketDetailDTO>(`/api/tickets/${t.id}/comments`, { body, visibility: vis }),
    onSuccess: (d) => {
      qc.setQueryData(['ticket', t.id], d);
      setBody('');
      void qc.invalidateQueries({ queryKey: ['tickets'] });
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const canWrite = staff || t.isMine;
  const visOptions: CommentVisibility[] = staff ? (t.isPublic ? ['reporter', 'public', 'internal'] : ['reporter', 'internal']) : ['reporter'];
  return (
    <div className="stack">
      <div className="thread">
        {t.comments.length === 0 && <p className="subtle">Noch keine Nachrichten.</p>}
        {t.comments.map((c) => (
          <div key={c.id} className={`msg ${c.author.isMine ? 'msg--mine' : ''} ${c.visibility === 'internal' ? 'msg--internal' : ''} ${c.visibility === 'public' ? 'msg--public' : ''}`}>
            <div className="msg__meta">
              <b>{c.author.isMine ? 'Sie' : c.author.name}</b>
              <span>{relTime(c.createdAt)}</span>
              {staff && c.visibility !== 'reporter' && <span>· {c.visibility === 'internal' ? '🔒 intern' : '📣 öffentlich'}</span>}
              {!staff && c.visibility === 'public' && <span>· an alle im Haus</span>}
            </div>
            <div className="msg__body">{c.body}</div>
          </div>
        ))}
      </div>
      {canWrite && (
        <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); if (body.trim()) send.mutate(); }}>
          <textarea className="textarea" style={{ minHeight: 80 }} placeholder={staff ? 'Antwort oder Notiz …' : 'Nachricht an die Hausverwaltung …'} value={body} onChange={(e) => setBody(e.target.value)} />
          <div className="row row--between row--wrap">
            {staff ? (
              <Seg value={vis} onChange={setVis} label="Sichtbarkeit" options={visOptions.map((v) => ({ value: v, label: v === 'internal' ? '🔒 Intern' : v === 'public' ? '📣 Alle Mieter' : '✉️ An Meldende' }))} />
            ) : <span className="subtle">Nur die Hausverwaltung liest mit.</span>}
            <button className="btn btn--primary" disabled={!body.trim() || send.isPending}>Senden</button>
          </div>
          {staff && <span className="field__hint">{COMMENT_VISIBILITY_LABEL[vis]}</span>}
        </form>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Mieter-Ansicht
const STEPS: Array<{ label: string; match: TicketStatus[] }> = [
  { label: 'Eingegangen', match: ['new'] },
  { label: 'Bekannt', match: ['acknowledged', 'waiting'] },
  { label: 'Termin/Arbeit', match: ['scheduled', 'in_progress'] },
  { label: 'Erledigt', match: ['resolved', 'closed'] },
];

function TenantTicket({ t }: { t: TicketDetailDTO }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [askNote, setAskNote] = useState(false);
  const idx = STEPS.findIndex((s) => s.match.includes(t.status));
  const affected = useMutation({
    mutationFn: (on: boolean) => (on ? api.post<TicketDetailDTO>(`/api/tickets/${t.id}/affected`, { note: note || undefined }) : api.del<TicketDetailDTO>(`/api/tickets/${t.id}/affected`)),
    onSuccess: (d) => {
      qc.setQueryData(['ticket', t.id], d);
      setAskNote(false);
      toast(d.affectedByMe ? 'Danke! Die Verwaltung weiß, dass es Sie auch betrifft.' : 'Entfernt');
    },
  });
  return (
    <div className="page page--narrow stack" style={{ ['--gap' as string]: '16px' }}>
      <Link to="/tickets" className="subtle" style={{ textDecoration: 'none' }}>← Meldungen</Link>
      <div className="card card--pad-lg stack">
        <div className="row row--wrap" style={{ gap: 6 }}>
          <span className="badge">#{t.number}</span>
          <StatusBadge status={t.status} tenant />
          {t.isPublic && <span className="badge badge--public">Im Haus bekannt</span>}
          <PriorityBadge priority={t.priority} />
        </div>
        <h1 style={{ fontSize: 24 }}>{CATEGORY_ICON[t.category]} {t.title}</h1>
        <div className="subtle">{CATEGORY_LABEL[t.category]} · {where(t)} · {t.buildingName} · gemeldet {relTime(t.createdAt)}</div>
        {t.status !== 'rejected' && (
          <div className="progress" aria-label="Bearbeitungsstand">
            {STEPS.map((s, i) => (
              <div key={s.label} className={`progress__step ${i < idx || (i === idx && i === 3) ? 'done' : i === idx ? 'current' : ''}`}>
                <div className="progress__bar" />{s.label}
              </div>
            ))}
          </div>
        )}
        {t.scheduledAt && (
          <div className="banner banner--ok"><span className="banner__icon">📅</span><div><b>Termin: {dateTime(t.scheduledAt)}</b><div className="subtle">{t.isMine ? 'Bitte sorgen Sie dafür, dass die Wohnung zugänglich ist.' : 'Handwerker ist beauftragt.'}</div></div></div>
        )}
        {t.description && <p style={{ whiteSpace: 'pre-wrap' }}>{t.description}</p>}
        {t.isMine && (t.accessPermission || t.availability) && (
          <div className="subtle">{t.accessPermission ? '🔑 Zutritt in Abwesenheit erlaubt' : ''}{t.availability ? ` · Erreichbar: ${t.availability}` : ''}</div>
        )}
      </div>

      {!t.isMine && t.isPublic && (
        <div className="card stack">
          <h3>Betrifft Sie das auch?</h3>
          <p className="subtle">Die Hausverwaltung kennt den Schaden bereits. Ein Klick hilft, das Ausmaß einzuschätzen – Ihr Name wird anderen Mietern nicht angezeigt.</p>
          <div className="row row--wrap">
            {t.affectedByMe ? (
              <button className="btn" onClick={() => affected.mutate(false)}>✓ Betrifft mich auch – zurücknehmen</button>
            ) : askNote ? (
              <div className="stack grow">
                <textarea className="textarea" style={{ minHeight: 70 }} placeholder="Optional: kurze Notiz an die Verwaltung (z. B. „bei mir im Bad auch“)" value={note} onChange={(e) => setNote(e.target.value)} />
                <div className="row"><button className="btn btn--accent" onClick={() => affected.mutate(true)}>Senden</button><button className="btn btn--ghost" onClick={() => setAskNote(false)}>Abbrechen</button></div>
              </div>
            ) : (
              <>
                <button className="btn btn--accent" onClick={() => affected.mutate(true)}>🙋 Betrifft mich auch</button>
                <button className="btn" onClick={() => setAskNote(true)}>Mit Notiz …</button>
              </>
            )}
            {t.affectedCount - (t.affectedByMe ? 1 : 0) > 0 && <span className="subtle">{t.affectedCount - (t.affectedByMe ? 1 : 0) === 1 ? '1 weiterer Haushalt betroffen' : `${t.affectedCount - (t.affectedByMe ? 1 : 0)} weitere Haushalte betroffen`}</span>}
          </div>
        </div>
      )}

      {(t.attachments.length > 0 || t.isMine) && (
        <div className="card stack"><h3>Fotos</h3><Photos t={t} onAdd={t.isMine && !['resolved', 'closed'].includes(t.status)} /></div>
      )}
      <div className="card stack"><h3>{t.isMine ? 'Nachrichten mit der Hausverwaltung' : 'Neuigkeiten der Hausverwaltung'}</h3><Thread t={t} staff={false} /></div>
      {t.isMine && t.events.length > 0 && (
        <div className="card stack">
          <h3>Verlauf</h3>
          <div className="timeline">
            {t.events.map((e) => (
              <div key={e.id} className="tl tl--done">
                <b>{e.type === 'status_changed' ? TICKET_STATUS_TENANT[(e.data as { to: TicketStatus }).to] : EVENT_LABEL[e.type] ?? e.type}</b>
                <span className="subtle"> · {dateTime(e.createdAt)}</span>
                {e.type === 'scheduled' && !!(e.data as { scheduledAt?: string }).scheduledAt && <div className="subtle">Termin: {dateTime((e.data as { scheduledAt: string }).scheduledAt)}</div>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Verwaltungs-Ansicht
function StaffTicket({ t }: { t: TicketDetailDTO }) {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const { canManage } = useAuth();
  const [publishOpen, setPublishOpen] = useState(false);
  const staffList = useQuery({ queryKey: ['staff'], queryFn: () => api.get<Array<{ id: string; name: string; role: string }>>('/api/staff') });
  const affected = useQuery({
    queryKey: ['affected', t.id],
    queryFn: () => api.get<Array<{ name: string; note: string | null; unit_label: string | null; created_at: string }>>(`/api/tickets/${t.id}/affected`),
    enabled: t.isPublic,
  });
  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch<TicketDetailDTO>(`/api/tickets/${t.id}`, body),
    onSuccess: (d) => {
      qc.setQueryData(['ticket', t.id], d);
      void qc.invalidateQueries({ queryKey: ['tickets'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast('Gespeichert');
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const [note, setNote] = useState(t.internalNote ?? '');
  const [contractor, setContractor] = useState(t.contractor ?? '');
  const [cost, setCost] = useState(t.costEstimate?.toString() ?? '');

  return (
    <div className="page">
      <div className="row row--between row--wrap" style={{ marginBottom: 14 }}>
        <Link to="/tickets" className="subtle" style={{ textDecoration: 'none' }}>← Alle Tickets</Link>
        <div className="row">
          {canManage && <button className="btn btn--sm" onClick={() => setPublishOpen(true)}>{t.isPublic ? '📣 Öffentlich – bearbeiten' : '📣 Für Mieter öffentlich machen'}</button>}
          {canManage && (
            <button className="btn btn--sm btn--ghost btn--danger" onClick={async () => {
              if (!confirm(`Ticket #${t.number} endgültig löschen?`)) return;
              await api.del(`/api/tickets/${t.id}`);
              void qc.invalidateQueries({ queryKey: ['tickets'] });
              nav('/tickets');
            }}>Löschen</button>
          )}
        </div>
      </div>
      <div className="detail">
        <div className="stack" style={{ ['--gap' as string]: '16px' }}>
          <div className="card card--pad-lg stack">
            <div className="row row--wrap" style={{ gap: 6 }}>
              <span className="badge mono">#{t.number}</span>
              <StatusBadge status={t.status} />
              <PriorityBadge priority={t.priority} />
              {t.isPublic && <span className="badge badge--public">📣 öffentlich · {t.affectedCount} weitere betroffen</span>}
              {t.boardPostId && <Link to={`/board/${t.boardPostId}`} className="badge badge--accent" style={{ textDecoration: 'none' }}>🧰 Sammeltermin</Link>}
            </div>
            <h1 style={{ fontSize: 24 }}>{CATEGORY_ICON[t.category]} {t.title}</h1>
            <div className="subtle">
              <Link to={`/buildings/${t.buildingId}`}>{t.buildingName}</Link> · {where(t)} · {CATEGORY_LABEL[t.category]} · {dateTime(t.createdAt)}
            </div>
            {t.description ? <p style={{ whiteSpace: 'pre-wrap' }}>{t.description}</p> : <p className="subtle">Keine Beschreibung.</p>}
            {t.isPublic && (
              <div className="banner" style={{ background: 'rgba(124,58,237,.08)' }}>
                <span className="banner__icon">📣</span>
                <div><b>Öffentlich als:</b> {t.publicTitle}<div className="subtle">{t.publicDescription || '—'}</div></div>
              </div>
            )}
          </div>
          <div className="card stack"><h3>Fotos ({t.attachments.length})</h3><Photos t={t} onAdd /></div>
          <div className="card stack"><h3>Kommunikation</h3><Thread t={t} staff /></div>
          {t.isPublic && (affected.data?.length ?? 0) > 0 && (
            <div className="card stack">
              <h3>Ebenfalls betroffen ({affected.data!.length})</h3>
              <div className="list">
                {affected.data!.map((a, i) => (
                  <div key={i} className="list__item"><div className="list__icon">🙋</div><div className="grow"><div className="list__title">{a.name}{a.unit_label ? ` · ${a.unit_label}` : ''}</div>{a.note && <div className="list__meta">„{a.note}“</div>}</div><span className="subtle">{relTime(a.created_at)}</span></div>
                ))}
              </div>
            </div>
          )}
        </div>

        <aside className="stack" style={{ ['--gap' as string]: '14px', position: 'sticky', top: 16 }}>
          <div className="card stack">
            <Field label="Status">{(id) => (
              <select id={id} className="select" value={t.status} onChange={(e) => patch.mutate({ status: e.target.value })}>
                {TICKET_STATUS.map((s) => <option key={s} value={s}>{TICKET_STATUS_LABEL[s]}</option>)}
              </select>
            )}</Field>
            <div className="row row--wrap" style={{ gap: 6 }}>
              {(['acknowledged', 'scheduled', 'in_progress', 'resolved'] as TicketStatus[]).filter((s) => s !== t.status).map((s) => (
                <button key={s} className="chip" onClick={() => patch.mutate({ status: s })}>→ {TICKET_STATUS_LABEL[s]}</button>
              ))}
            </div>
            <Field label="Priorität">{(id) => (
              <select id={id} className="select" value={t.priority} onChange={(e) => patch.mutate({ priority: e.target.value })}>
                {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
              </select>
            )}</Field>
            <Field label="Gewerk">{(id) => (
              <select id={id} className="select" value={t.category} onChange={(e) => patch.mutate({ category: e.target.value })}>
                {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_ICON[c]} {CATEGORY_LABEL[c]}</option>)}
              </select>
            )}</Field>
            <Field label="Zuständig">{(id) => (
              <select id={id} className="select" value={t.assignee?.id ?? ''} onChange={(e) => patch.mutate({ assigneeId: e.target.value || null })}>
                <option value="">— niemand —</option>
                {staffList.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            )}</Field>
            <Field label="Handwerker / Firma">{(id) => <input id={id} className="input" value={contractor} onChange={(e) => setContractor(e.target.value)} onBlur={() => contractor !== (t.contractor ?? '') && patch.mutate({ contractor: contractor || null })} placeholder="z. B. Sanitär Müller" />}</Field>
            <Field label="Termin" hint="Melder und Betroffene werden benachrichtigt">{(id) => (
              <input id={id} className="input" type="datetime-local" defaultValue={toLocalInput(t.scheduledAt)} onBlur={(e) => { const v = fromLocalInput(e.target.value); if (v !== t.scheduledAt) patch.mutate({ scheduledAt: v, ...(v && ['new', 'acknowledged'].includes(t.status) ? { status: 'scheduled' } : {}) }); }} />
            )}</Field>
            <div className="row">
              <Field label="Fällig bis">{(id) => <input id={id} className="input" type="date" defaultValue={t.dueDate ?? ''} onBlur={(e) => (e.target.value || null) !== t.dueDate && patch.mutate({ dueDate: e.target.value || null })} />}</Field>
              <Field label="Kosten (€)">{(id) => <input id={id} className="input" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} onBlur={() => { const v = cost ? Number(cost.replace(',', '.')) : null; if (v !== (t.costEstimate ?? null) && (v === null || Number.isFinite(v))) patch.mutate({ costEstimate: v }); }} />}</Field>
            </div>
            <Field label="Interne Notiz" hint="🔒 Nur für die Verwaltung">{(id) => <textarea id={id} className="textarea" style={{ minHeight: 70 }} value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => note !== (t.internalNote ?? '') && patch.mutate({ internalNote: note || null })} />}</Field>
          </div>
          <div className="card stack">
            <h3>Meldende Person</h3>
            {t.reporter ? (
              <div className="stack" style={{ ['--gap' as string]: '4px' }}>
                <b>{t.reporter.name}</b>
                <a href={`mailto:${t.reporter.email}`} className="subtle">{t.reporter.email}</a>
                {t.reporter.phone && <a href={`tel:${t.reporter.phone}`} className="subtle">📞 {t.reporter.phone}</a>}
              </div>
            ) : <span className="subtle">unbekannt</span>}
            {t.accessPermission && <span className="badge badge--done">🔑 Zutritt in Abwesenheit erlaubt</span>}
            {t.availability && <div className="subtle">Erreichbar: {t.availability}</div>}
          </div>
          <div className="card stack">
            <h3>Verlauf</h3>
            <div className="timeline">
              {t.events.map((e) => (
                <div key={e.id} className="tl tl--done">
                  <b>{EVENT_LABEL[e.type] ?? e.type}</b>
                  {e.type === 'status_changed' && <span> → {TICKET_STATUS_LABEL[(e.data as { to: TicketStatus }).to]}</span>}
                  <div className="subtle">{e.actorName} · {dateTime(e.createdAt)}</div>
                </div>
              ))}
            </div>
          </div>
        </aside>
      </div>
      {publishOpen && <PublishDialog t={t} onClose={() => setPublishOpen(false)} />}
    </div>
  );
}

function PublishDialog({ t, onClose }: { t: TicketDetailDTO; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState(t.publicTitle ?? `${CATEGORY_LABEL[t.category]}: ${t.commonArea ? COMMON_AREA_LABEL[t.commonArea] : 'im Haus'}`);
  const [desc, setDesc] = useState(t.publicDescription ?? 'Der Schaden ist der Hausverwaltung bekannt. Wir kümmern uns darum und informieren Sie hier über den Fortschritt.');
  const [photos, setPhotos] = useState<string[]>(t.attachments.filter((a) => a.isPublic).map((a) => a.id));
  const m = useMutation({
    mutationFn: (isPublic: boolean) => api.post<TicketDetailDTO>(`/api/tickets/${t.id}/publish`, { isPublic, publicTitle: title, publicDescription: desc, publicAttachmentIds: photos }),
    onSuccess: (d) => {
      qc.setQueryData(['ticket', t.id], d);
      void qc.invalidateQueries({ queryKey: ['tickets'] });
      toast(d.isPublic ? 'Alle Mieter des Hauses wurden informiert' : 'Nicht mehr öffentlich');
      onClose();
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  return (
    <Modal title="Für alle Mieter des Hauses sichtbar machen" onClose={onClose} footer={
      <>
        {t.isPublic && <button className="btn btn--danger" onClick={() => m.mutate(false)}>Nicht mehr öffentlich</button>}
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn btn--accent" disabled={!title.trim() || m.isPending} onClick={() => m.mutate(true)}>{t.isPublic ? 'Aktualisieren' : 'Veröffentlichen & Mieter informieren'}</button>
      </>
    }>
      <div className="stack">
        <div className="banner"><span className="banner__icon">🕶️</span><div>Andere Mieter sehen <b>nur</b> diesen neutralen Text – nie Name, Wohnung, Raum oder den Originaltext der Meldung. Formulieren Sie ohne personenbezogene Angaben.</div></div>
        <Field label="Öffentlicher Titel">{(id) => <input id={id} className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={140} />}</Field>
        <Field label="Öffentliche Beschreibung">{(id) => <textarea id={id} className="textarea" value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={2000} />}</Field>
        {t.attachments.length > 0 && (
          <div className="field">
            <span className="field__label">Fotos freigeben (Standard: keine)</span>
            <div className="photos">
              {t.attachments.map((a) => {
                const on = photos.includes(a.id);
                return (
                  <button key={a.id} type="button" className="photo" style={{ outline: on ? '3px solid var(--accent)' : 'none', opacity: on ? 1 : 0.6 }} onClick={() => setPhotos(on ? photos.filter((x) => x !== a.id) : [...photos, a.id])}>
                    <img src={a.thumbUrl} alt="" />
                    {on && <span className="photo__tag">öffentlich</span>}
                  </button>
                );
              })}
            </div>
            <span className="field__hint">Nur Fotos ohne private Einblicke in Wohnungen freigeben.</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
