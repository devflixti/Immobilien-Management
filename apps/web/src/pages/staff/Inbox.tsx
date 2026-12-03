import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CATEGORIES, CATEGORY_ICON, CATEGORY_LABEL, COMMON_AREA_LABEL, TICKET_STATUS, TICKET_STATUS_LABEL, type BuildingDTO, type TicketDTO } from '@hauslotse/shared';
import { api, qs } from '../../lib/api';
import { relTime } from '../../lib/format';
import { Empty, ErrorBox, Loading, PriorityBadge, StatusBadge } from '../../ui';

export function Inbox() {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? 'open';
  const buildingId = params.get('buildingId') ?? '';
  const category = params.get('category') ?? '';
  const scope = params.get('scope') ?? 'all';
  const [search, setSearch] = useState(params.get('q') ?? '');
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v); else p.delete(k);
    setParams(p, { replace: true });
  };
  useEffect(() => {
    const h = setTimeout(() => set('q', search.trim()), 300);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  const buildings = useQuery({ queryKey: ['buildings'], queryFn: () => api.get<BuildingDTO[]>('/api/buildings') });
  const q = useQuery({
    queryKey: ['tickets', 'inbox', status, buildingId, category, scope, params.get('q')],
    queryFn: () => api.get<TicketDTO[]>(`/api/tickets${qs({ status, buildingId, category, scope, q: params.get('q') ?? undefined, limit: 200 })}`),
    refetchInterval: 30_000,
  });

  return (
    <div className="page">
      <div className="page__head">
        <div><h1>Tickets</h1><p className="muted">{q.data ? `${q.data.length} Treffer` : ' '}</p></div>
      </div>
      <div className="filters">
        <input className="input input--sm" style={{ maxWidth: 260 }} placeholder="Suchen: Titel, Haus, Mieter, Nr." value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Suche" />
        <select className="select select--sm" style={{ width: 'auto' }} value={status} onChange={(e) => set('status', e.target.value)} aria-label="Status">
          <option value="open">Alle offenen</option>
          <option value="all">Alle</option>
          {TICKET_STATUS.map((s) => <option key={s} value={s}>{TICKET_STATUS_LABEL[s]}</option>)}
        </select>
        <select className="select select--sm" style={{ width: 'auto' }} value={buildingId} onChange={(e) => set('buildingId', e.target.value)} aria-label="Haus">
          <option value="">Alle Häuser</option>
          {buildings.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <select className="select select--sm" style={{ width: 'auto' }} value={category} onChange={(e) => set('category', e.target.value)} aria-label="Gewerk">
          <option value="">Alle Gewerke</option>
          {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_ICON[c]} {CATEGORY_LABEL[c]}</option>)}
        </select>
        <select className="select select--sm" style={{ width: 'auto' }} value={scope} onChange={(e) => set('scope', e.target.value)} aria-label="Ansicht">
          <option value="all">Alle</option>
          <option value="mine">Mir zugewiesen</option>
          <option value="public">Öffentliche</option>
        </select>
      </div>
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : q.data!.length === 0 ? (
        <div className="card"><Empty icon="🎉" title="Keine Tickets">Mit diesen Filtern ist alles erledigt.</Empty></div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>Nr.</th><th>Meldung</th><th>Haus / Ort</th><th>Status</th><th>Zuständig</th><th>Gemeldet</th></tr>
            </thead>
            <tbody>
              {q.data!.map((t) => (
                <tr key={t.id} className={`clickable ${t.priority === 'emergency' ? 'is-emergency' : ''}`} onClick={() => nav(`/tickets/${t.id}`)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && nav(`/tickets/${t.id}`)}>
                  <td className="mono subtle">#{t.number}</td>
                  <td>
                    <div className="row" style={{ gap: 10 }}>
                      <span style={{ fontSize: 20 }}>{CATEGORY_ICON[t.category]}</span>
                      <div>
                        <div style={{ fontWeight: 600 }}>{t.title}</div>
                        <div className="row row--wrap subtle" style={{ gap: 6 }}>
                          <span>{t.reporter?.name}</span>
                          {t.attachmentCount > 0 && <span>📷 {t.attachmentCount}</span>}
                          {t.commentCount > 0 && <span>💬 {t.commentCount}</span>}
                          {t.isPublic && <span className="badge badge--public">📣 {t.affectedCount}</span>}
                          {t.boardPostId && <span className="badge badge--accent">🧰</span>}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td><div>{t.buildingName}</div><div className="subtle">{t.unitLabel ?? (t.commonArea ? COMMON_AREA_LABEL[t.commonArea] : '')}{t.room ? ` · ${t.room}` : ''}</div></td>
                  <td><div className="stack" style={{ ['--gap' as string]: '4px', alignItems: 'flex-start' }}><StatusBadge status={t.status} /><PriorityBadge priority={t.priority} /></div></td>
                  <td className="subtle">{t.assignee?.name ?? '—'}{t.contractor ? <div>👷 {t.contractor}</div> : null}</td>
                  <td className="subtle nowrap">{relTime(t.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
