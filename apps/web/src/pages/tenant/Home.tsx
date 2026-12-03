import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CATEGORY_ICON, COMMON_AREA_LABEL, isOpen, type BoardPostDTO, type TicketDTO } from '@hauslotse/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { relTime } from '../../lib/format';
import { Empty, StatusBadge } from '../../ui';
import { PostCard } from '../common/Board';
import { NextAppointment } from '../common/Appointments';

function greeting() {
  const h = new Date().getHours();
  return h < 11 ? 'Guten Morgen' : h < 18 ? 'Hallo' : 'Guten Abend';
}

export function TenantHome() {
  const { me } = useAuth();
  const tickets = useQuery({ queryKey: ['tickets', 'home'], queryFn: () => api.get<TicketDTO[]>('/api/tickets?status=all&limit=50') });
  const board = useQuery({ queryKey: ['board', false], queryFn: () => api.get<BoardPostDTO[]>('/api/board') });
  const mine = (tickets.data ?? []).filter((t) => t.isMine);
  const myOpen = mine.filter((t) => isOpen(t.status));
  const publicOpen = (tickets.data ?? []).filter((t) => !t.isMine && t.isPublic && isOpen(t.status));
  const bundles = (board.data ?? []).filter((p) => p.kind === 'bundle');
  const others = (board.data ?? []).filter((p) => p.kind !== 'bundle').slice(0, 3);
  const first = me!.tenancies[0];
  const buildingIds = [...new Set(me!.tenancies.map((t) => t.buildingId))];

  return (
    <div className="page page--narrow stack" style={{ ['--gap' as string]: '18px' }}>
      <section className="hero">
        <div className="muted">{greeting()}, {me!.user.name.split(' ')[0]} 👋</div>
        <h1 style={{ marginTop: 6, fontSize: 26 }}>Ist bei Ihnen alles in Ordnung?</h1>
        {first && <div className="muted" style={{ marginTop: 6 }}>{me!.tenancies.map((t) => `${t.unitLabel} · ${t.buildingName}`).join(' | ')}</div>}
        <Link to="/report" className="btn btn--accent btn--lg">📸 Schaden melden</Link>
      </section>

      <NextAppointment />

      {bundles.length > 0 && (
        <section className="stack">
          <div className="section-title" style={{ margin: '6px 0 0' }}>🧰 Handwerker kommt ins Haus</div>
          {bundles.map((p) => <PostCard key={p.id} p={p} />)}
        </section>
      )}

      <section>
        <div className="row row--between">
          <div className="section-title">Meine offenen Meldungen</div>
          <Link to="/tickets" className="subtle">Alle →</Link>
        </div>
        <div className="card">
          {tickets.isLoading ? <div className="skeleton" style={{ height: 60 }} /> : myOpen.length === 0 ? (
            <Empty icon="✨" title="Alles erledigt">Keine offenen Meldungen.</Empty>
          ) : (
            <div className="list">
              {myOpen.map((t) => (
                <Link key={t.id} to={`/tickets/${t.id}`} className="list__item">
                  <div className="list__icon">{CATEGORY_ICON[t.category]}</div>
                  <div className="grow">
                    <div className="list__title">{t.title}</div>
                    <div className="list__meta"><StatusBadge status={t.status} tenant /><span>#{t.number}</span><span>{relTime(t.updatedAt)}</span></div>
                  </div>
                  {t.commentCount > 0 && <span className="badge">💬 {t.commentCount}</span>}
                </Link>
              ))}
            </div>
          )}
        </div>
      </section>

      {publicOpen.length > 0 && (
        <section>
          <div className="section-title">Bekannt im Haus – wird bearbeitet</div>
          <div className="card">
            <div className="list">
              {publicOpen.map((t) => (
                <Link key={t.id} to={`/tickets/${t.id}`} className="list__item">
                  <div className="list__icon">{CATEGORY_ICON[t.category]}</div>
                  <div className="grow">
                    <div className="list__title">{t.title}</div>
                    <div className="list__meta"><StatusBadge status={t.status} tenant />{t.commonArea && <span>{COMMON_AREA_LABEL[t.commonArea]}</span>}{t.affectedCount - (t.affectedByMe ? 1 : 0) > 0 && <span>{t.affectedCount - (t.affectedByMe ? 1 : 0)} weitere betroffen</span>}</div>
                  </div>
                  {t.affectedByMe ? <span className="badge badge--done">✓ betrifft mich</span> : <span className="badge">🙋 Ich auch?</span>}
                </Link>
              ))}
            </div>
          </div>
        </section>
      )}

      {others.length > 0 && (
        <section className="stack">
          <div className="row row--between"><div className="section-title" style={{ margin: '6px 0 0' }}>Pinnwand</div><Link to="/board" className="subtle">Alle →</Link></div>
          {others.map((p) => <PostCard key={p.id} p={p} compact />)}
        </section>
      )}

      <section className="grid grid--2">
        {buildingIds.map((id) => {
          const t = me!.tenancies.find((x) => x.buildingId === id)!;
          return (
            <Link key={id} to={`/house/${id}`} className="card card--link">
              <div className="row"><div className="list__icon">🧊</div><div><h3>Ihr Haus in 3D</h3><div className="subtle">{t.buildingName} – mit Sonnenstand & Umgebung</div></div></div>
            </Link>
          );
        })}
        {me!.organization.emergencyPhone && (
          <a href={`tel:${me!.organization.emergencyPhone}`} className="card card--link" style={{ textDecoration: 'none' }}>
            <div className="row"><div className="list__icon">📞</div><div><h3>Notdienst</h3><div className="subtle">{me!.organization.emergencyPhone} – bei Wasser, Gas, Strom</div></div></div>
          </a>
        )}
      </section>
    </div>
  );
}
