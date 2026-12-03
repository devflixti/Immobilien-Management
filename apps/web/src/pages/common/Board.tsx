import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CATEGORIES,
  CATEGORY_ICON,
  CATEGORY_LABEL,
  POST_KIND_LABEL,
  type BoardPostDTO,
  type BuildingDTO,
  type Category,
  type PostKind,
  type TicketDTO,
} from '@hauslotse/shared';
import { api, fieldErrors, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { dateLong, dateShort, daysUntil, relTime } from '../../lib/format';
import { Empty, ErrorBox, Field, Loading, Modal, Seg, StatusBadge, useToast } from '../../ui';

const KIND_ICON: Record<PostKind, string> = { info: 'ℹ️', bundle: '🧰', event: '📅', warning: '⚠️' };

export function PostCard({ p, compact }: { p: BoardPostDTO; compact?: boolean }) {
  const { staff } = useAuth();
  const left = daysUntil(p.respondUntil);
  const isBundle = p.kind === 'bundle';
  return (
    <Link to={`/board/${p.id}`} className={`card card--link ${isBundle ? 'bundle' : ''} ${p.kind === 'warning' ? 'card--warn' : ''}`} style={{ display: 'block' }}>
      <div className="row row--top">
        <div className="list__icon" style={{ background: isBundle ? 'var(--accent-soft)' : undefined }}>{isBundle && p.category ? CATEGORY_ICON[p.category] : KIND_ICON[p.kind]}</div>
        <div className="grow stack" style={{ ['--gap' as string]: '4px' }}>
          <div className="row row--wrap" style={{ gap: 6 }}>
            <span className={`badge ${isBundle ? 'badge--accent' : ''}`}>{POST_KIND_LABEL[p.kind]}</span>
            {p.pinned && <span className="badge">📌 angeheftet</span>}
            {!staff && !p.readByMe && <span className="badge badge--new">neu</span>}
            {p.archived && <span className="badge">archiviert</span>}
            {isBundle && !staff && left != null && left >= 0 && <span className="badge badge--accent only-mobile">⏳ noch {left} {left === 1 ? 'Tag' : 'Tage'}</span>}
            {isBundle && staff && <span className="badge only-mobile">{p.ticketCount} Meldungen</span>}
          </div>
          <h3 style={{ fontSize: 16.5 }}>{p.title}</h3>
          {!compact && p.body && <p className="muted" style={{ display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{p.body}</p>}
          <div className="list__meta">
            {p.eventDate && <span>📅 {dateShort(p.eventDate)}</span>}
            {isBundle && p.contractor && <span>👷 {p.contractor}</span>}
            {staff && <span>🏢 {p.buildings.map((b) => b.name).join(', ')}</span>}
            <span>{relTime(p.createdAt)}</span>
          </div>
        </div>
        {isBundle && (
          <div className="hide-mobile" style={{ textAlign: 'right' }}>
            {staff ? (
              <><div className="countdown">{p.ticketCount}</div><div className="subtle">Meldungen</div></>
            ) : left != null && left >= 0 ? (
              <><div className="countdown">{left}</div><div className="subtle">{left === 1 ? 'Tag' : 'Tage'} zum Melden</div></>
            ) : null}
          </div>
        )}
      </div>
    </Link>
  );
}

export function BoardPage() {
  const { staff, canManage } = useAuth();
  const [params, setParams] = useSearchParams();
  const [archived, setArchived] = useState(false);
  const q = useQuery({ queryKey: ['board', archived], queryFn: () => api.get<BoardPostDTO[]>(`/api/board${qs({ archived: archived || undefined })}`) });
  const creating = params.get('new') === '1';
  return (
    <div className={`page ${staff ? '' : 'page--narrow'}`}>
      <div className="page__head">
        <div>
          <h1>Pinnwand</h1>
          <p className="muted">{staff ? 'Infos, Termine und Sammeltermine für Ihre Häuser.' : 'Neuigkeiten Ihrer Hausverwaltung.'}</p>
        </div>
        {canManage && (
          <div className="row">
            <Seg value={archived ? 'a' : 'c'} onChange={(v) => setArchived(v === 'a')} options={[{ value: 'c', label: 'Aktuell' }, { value: 'a', label: 'Alle' }]} />
            <button className="btn btn--accent" onClick={() => setParams({ new: '1' })}>+ Neuer Beitrag</button>
          </div>
        )}
      </div>
      {canManage && (
        <div className="banner" style={{ marginBottom: 16 }}>
          <span className="banner__icon">💡</span>
          <div><b>Tipp – Sammeltermin:</b> Kommt ein Handwerker ohnehin ins Haus, kündigen Sie es hier an. Mieter melden passende Schäden direkt dazu – ein Auftrag, eine Anfahrt, weniger Kosten.</div>
        </div>
      )}
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : q.data!.length === 0 ? (
        <Empty icon="📌" title="Noch keine Beiträge">{staff ? 'Legen Sie den ersten Beitrag an.' : 'Hier erscheinen Infos Ihrer Hausverwaltung.'}</Empty>
      ) : (
        <div className="stack">{q.data!.map((p) => <PostCard key={p.id} p={p} />)}</div>
      )}
      {creating && <PostEditor onClose={() => setParams({})} initial={params.get('building') ? { buildingIds: [params.get('building')!] } : undefined} />}
    </div>
  );
}

export function PostEditor({ onClose, initial }: { onClose: () => void; initial?: Partial<{ buildingIds: string[]; kind: PostKind; category: Category; title: string; body: string; ticketIds: string[] }> }) {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const buildings = useQuery({ queryKey: ['buildings'], queryFn: () => api.get<BuildingDTO[]>('/api/buildings') });
  const in3w = new Date(Date.now() + 21 * 86400000).toISOString().slice(0, 10);
  const in2w = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  const [f, setF] = useState({
    kind: initial?.kind ?? ('bundle' as PostKind),
    title: initial?.title ?? '',
    body: initial?.body ?? '',
    category: (initial?.category ?? 'plumbing') as Category,
    contractor: '',
    eventDate: in3w,
    respondUntil: in2w,
    pinned: false,
    buildingIds: initial?.buildingIds ?? ([] as string[]),
    ticketIds: initial?.ticketIds ?? [],
  });
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    if (!f.title && f.kind === 'bundle') setF((x) => ({ ...x, title: `${CATEGORY_LABEL[x.category]}: Firma kommt ins Haus – Schäden jetzt melden` }));
  }, [f.kind, f.category, f.title]);
  const save = useMutation({
    mutationFn: () => api.post<BoardPostDTO>('/api/board', {
      ...f,
      category: f.kind === 'bundle' ? f.category : null,
      eventDate: f.kind === 'info' ? null : f.eventDate || null,
      respondUntil: f.kind === 'bundle' ? f.respondUntil || null : null,
      contractor: f.contractor || null,
    }),
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['board'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast('Veröffentlicht – Mieter wurden benachrichtigt');
      onClose();
      nav(`/board/${p.id}`);
    },
    onError: setErr,
  });
  const fe = fieldErrors(err);
  const toggleB = (id: string) => setF({ ...f, buildingIds: f.buildingIds.includes(id) ? f.buildingIds.filter((x) => x !== id) : [...f.buildingIds, id] });
  return (
    <Modal title="Neuer Pinnwand-Beitrag" onClose={onClose} wide footer={<><button className="btn" onClick={onClose}>Abbrechen</button><button className="btn btn--accent" disabled={save.isPending || !f.buildingIds.length || !f.title.trim()} onClick={() => save.mutate()}>Veröffentlichen</button></>}>
      <div className="stack" style={{ ['--gap' as string]: '14px' }}>
        {!!err && !Object.keys(fe).length && <ErrorBox error={err} />}
        <Seg value={f.kind} onChange={(kind) => setF({ ...f, kind, title: kind === f.kind ? f.title : '' })} options={(['bundle', 'info', 'event', 'warning'] as PostKind[]).map((k) => ({ value: k, label: `${KIND_ICON[k]} ${POST_KIND_LABEL[k]}` }))} />
        {f.kind === 'bundle' && (
          <>
            <div className="field">
              <span className="field__label">Gewerk</span>
              <div className="tag-cloud">
                {CATEGORIES.filter((c) => c !== 'noise_neighbors').map((c) => (
                  <button key={c} type="button" className="chip" aria-pressed={f.category === c} onClick={() => setF({ ...f, category: c, title: '' })}>{CATEGORY_ICON[c]} {CATEGORY_LABEL[c]}</button>
                ))}
              </div>
            </div>
            <div className="grid grid--3">
              <Field label="Firma (optional)">{(id) => <input id={id} className="input" value={f.contractor} onChange={(e) => setF({ ...f, contractor: e.target.value })} placeholder="z. B. Wasserfroh GmbH" />}</Field>
              <Field label="Termin im Haus">{(id) => <input id={id} className="input" type="date" value={f.eventDate} onChange={(e) => setF({ ...f, eventDate: e.target.value })} />}</Field>
              <Field label="Meldungen bis">{(id) => <input id={id} className="input" type="date" value={f.respondUntil} onChange={(e) => setF({ ...f, respondUntil: e.target.value })} />}</Field>
            </div>
          </>
        )}
        {f.kind === 'event' && <Field label="Datum">{(id) => <input id={id} className="input" type="date" value={f.eventDate} onChange={(e) => setF({ ...f, eventDate: e.target.value })} />}</Field>}
        <Field label="Titel" error={fe.title}>{(id) => <input id={id} className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={140} />}</Field>
        <Field label="Text">{(id) => <textarea id={id} className="textarea" value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} placeholder={f.kind === 'bundle' ? 'z. B. Tropft ein Wasserhahn, läuft die Spülung nach oder ist eine Silikonfuge schimmelig? Melden Sie es bis zum Stichtag – die Firma erledigt alles in einem Termin.' : ''} />}</Field>
        <div className="field">
          <div className="row row--between">
            <span className="field__label">Für welche Häuser?</span>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setF({ ...f, buildingIds: f.buildingIds.length === buildings.data?.length ? [] : buildings.data?.map((b) => b.id) ?? [] })}>Alle / keine</button>
          </div>
          <div className="tag-cloud">
            {buildings.data?.map((b) => <button type="button" key={b.id} className="chip" aria-pressed={f.buildingIds.includes(b.id)} onClick={() => toggleB(b.id)}>{b.name}</button>)}
          </div>
          {f.ticketIds.length > 0 && <span className="field__hint">🔗 {f.ticketIds.length} vorhandene Tickets werden diesem Sammeltermin zugeordnet.</span>}
        </div>
        <label className="check"><input type="checkbox" checked={f.pinned} onChange={(e) => setF({ ...f, pinned: e.target.checked })} /><span>Oben anheften</span></label>
      </div>
    </Modal>
  );
}

export function BoardPostPage() {
  const { id } = useParams();
  const { staff, canManage } = useAuth();
  const qc = useQueryClient();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['board-post', id], queryFn: () => api.get<BoardPostDTO>(`/api/board/${id}`) });
  const tickets = useQuery({
    queryKey: ['tickets', 'post', id],
    queryFn: () => api.get<TicketDTO[]>(`/api/tickets${qs({ boardPostId: id, status: 'all' })}`),
    enabled: staff,
  });
  useEffect(() => {
    if (q.data && !staff && !q.data.readByMe) void api.post(`/api/board/${id}/read`).then(() => qc.invalidateQueries({ queryKey: ['board'] }));
  }, [q.data, staff, id, qc]);
  if (q.isLoading) return <Loading />;
  if (q.error) return <div className="page"><ErrorBox error={q.error} /></div>;
  const p = q.data!;
  const left = daysUntil(p.respondUntil);
  const open = p.kind === 'bundle' && (left == null || left >= 0);
  return (
    <div className="page page--narrow stack" style={{ ['--gap' as string]: '16px' }}>
      <Link to="/board" className="subtle" style={{ textDecoration: 'none' }}>← Pinnwand</Link>
      <div className={`card card--pad-lg stack ${p.kind === 'bundle' ? 'bundle' : ''}`}>
        <div className="row row--wrap" style={{ gap: 6 }}>
          <span className="badge badge--accent">{KIND_ICON[p.kind]} {POST_KIND_LABEL[p.kind]}</span>
          {p.category && <span className="badge">{CATEGORY_ICON[p.category]} {CATEGORY_LABEL[p.category]}</span>}
        </div>
        <h1 style={{ fontSize: 26 }}>{p.title}</h1>
        <div className="subtle">{p.authorName} · {relTime(p.createdAt)}{staff ? ` · ${p.buildings.map((b) => b.name).join(', ')}` : ''}</div>
        {p.body && <p style={{ whiteSpace: 'pre-wrap' }}>{p.body}</p>}
        {(p.eventDate || p.contractor) && (
          <div className="grid grid--2">
            {p.eventDate && <div className="card card--flat"><div className="subtle">Termin im Haus</div><b>{dateLong(p.eventDate)}</b></div>}
            {p.contractor && <div className="card card--flat"><div className="subtle">Firma</div><b>{p.contractor}</b></div>}
            {p.respondUntil && <div className="card card--flat"><div className="subtle">Melden bis</div><b>{dateLong(p.respondUntil)}</b>{left != null && left >= 0 && <div className="subtle">noch {left} Tag(e)</div>}</div>}
          </div>
        )}
        {!staff && p.kind === 'bundle' && (
          <div className="stack">
            {p.myTicketCount > 0 && <div className="banner banner--ok"><span className="banner__icon">✓</span><div>Sie haben {p.myTicketCount} Schaden/Schäden zu diesem Termin gemeldet.</div></div>}
            {open ? (
              <button className="btn btn--accent btn--lg" onClick={() => nav(`/report?post=${p.id}&category=${p.category}`)}>{CATEGORY_ICON[p.category!]} Schaden zu diesem Termin melden</button>
            ) : <div className="banner banner--warn"><span className="banner__icon">⏰</span><div>Die Meldefrist ist abgelaufen.</div></div>}
          </div>
        )}
      </div>
      {staff && p.kind === 'bundle' && (
        <div className="card stack">
          <div className="row row--between">
            <h3>Gesammelte Meldungen ({tickets.data?.length ?? 0})</h3>
            {p.readCount != null && <span className="subtle">👁 von {p.readCount} Mieter:innen gelesen</span>}
          </div>
          {tickets.data?.length === 0 && <p className="subtle">Noch keine Meldungen zu diesem Termin.</p>}
          <div className="list">
            {tickets.data?.map((t) => (
              <Link key={t.id} to={`/tickets/${t.id}`} className="list__item">
                <div className="list__icon">{CATEGORY_ICON[t.category]}</div>
                <div className="grow"><div className="list__title">{t.title}</div><div className="list__meta"><span>{t.buildingName}</span><span>{t.unitLabel ?? t.commonArea}</span><span>{t.reporter?.name}</span></div></div>
                <StatusBadge status={t.status} />
              </Link>
            ))}
          </div>
          {(tickets.data?.length ?? 0) > 0 && (
            <button className="btn" onClick={() => {
              const rows = [['Nr', 'Haus', 'Wohnung/Ort', 'Titel', 'Beschreibung', 'Mieter', 'Telefon', 'Zutritt erlaubt', 'Erreichbarkeit']];
              for (const t of tickets.data!) rows.push([String(t.number), t.buildingName, t.unitLabel ?? t.commonArea ?? '', t.title, t.description, t.reporter?.name ?? '', t.reporter?.phone ?? '', t.accessPermission ? 'ja' : 'nein', t.availability ?? '']);
              const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\n');
              const a = document.createElement('a');
              a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
              a.download = `Sammelauftrag-${p.eventDate ?? 'termin'}.csv`;
              a.click();
            }}>⬇︎ Auftragsliste für die Firma (CSV)</button>
          )}
        </div>
      )}
      {canManage && (
        <div className="row">
          <button className="btn btn--sm" onClick={async () => { await api.patch(`/api/board/${p.id}`, { archived: !p.archived }); void qc.invalidateQueries({ queryKey: ['board'] }); void q.refetch(); }}>{p.archived ? 'Wiederherstellen' : 'Archivieren'}</button>
          <button className="btn btn--sm btn--ghost btn--danger" onClick={async () => { if (!confirm('Beitrag löschen?')) return; await api.del(`/api/board/${p.id}`); void qc.invalidateQueries({ queryKey: ['board'] }); nav('/board'); }}>Löschen</button>
        </div>
      )}
    </div>
  );
}
