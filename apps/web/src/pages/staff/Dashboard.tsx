import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CATEGORY_ICON, CATEGORY_LABEL, COMMON_AREA_LABEL, type DashboardDTO, type SynergyDTO } from '@hauslotse/shared';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { relTime } from '../../lib/format';
import { Empty, ErrorBox, Loading, PriorityBadge, Seg, StatusBadge } from '../../ui';
import { PostEditor } from '../common/Board';

export function Dashboard() {
  const { me, canManage } = useAuth();
  const nav = useNavigate();
  const [radius, setRadius] = useState('3');
  const q = useQuery({ queryKey: ['dashboard', radius], queryFn: () => api.get<DashboardDTO>(`/api/dashboard${qs({ radiusKm: radius })}`), refetchInterval: 60_000 });
  const [bundleFrom, setBundleFrom] = useState<SynergyDTO | null>(null);
  if (q.isLoading) return <Loading />;
  if (q.error) return <div className="page"><ErrorBox error={q.error} /></div>;
  const d = q.data!;
  const maxCat = Math.max(1, ...d.byCategory.map((c) => c.open));

  if (d.counts.buildings === 0) {
    return (
      <div className="page page--narrow stack" style={{ ['--gap' as string]: '18px' }}>
        <h1>Willkommen, {me!.user.name.split(' ')[0]}!</h1>
        <p className="muted">In drei Schritten startklar:</p>
        {[
          ['🏢', 'Häuser anlegen', 'Adressliste importieren oder einzeln anlegen. Koordinaten und 3D-Umgebung kommen automatisch.', '/import', 'Adressliste importieren'],
          ['🚪', 'Wohnungen & Mieter', 'Wohnungen generieren und pro Wohnung einen Einladungsbrief mit QR-Code drucken.', '/buildings', 'Zu den Häusern'],
          ['📌', 'Erste Info posten', 'Begrüßen Sie Ihre Mieter auf der Pinnwand.', '/board?new=1', 'Beitrag schreiben'],
        ].map(([i, t, s, to, cta], n) => (
          <div key={t} className="card row row--top">
            <div className="list__icon">{i}</div>
            <div className="grow stack" style={{ ['--gap' as string]: '6px' }}><h3>{n + 1}. {t}</h3><p className="subtle">{s}</p><div><Link to={to!} className="btn btn--sm btn--primary">{cta}</Link></div></div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page__head">
        <div>
          <h1>Cockpit</h1>
          <p className="muted">{me!.organization.name} · {d.counts.buildings} Häuser · {d.counts.tenants} Mieter:innen im Portal</p>
        </div>
        <Link to="/tickets" className="btn btn--primary">Ticket-Eingang →</Link>
      </div>

      <div className="grid grid--kpi">
        <Kpi label="Offene Tickets" value={d.counts.open} to="/tickets" />
        <Kpi label="Neu / ungesehen" value={d.counts.new} alert={d.counts.new > 0} to="/tickets?status=new" />
        <Kpi label="Notfälle offen" value={d.counts.emergencies} alert={d.counts.emergencies > 0} to="/tickets" />
        <Kpi label="Überfällig" value={d.counts.overdue} alert={d.counts.overdue > 0} />
        <Kpi label="Erledigt (30 Tage)" value={d.counts.resolvedLast30} />
        <Kpi label="Ø Erstreaktion" value={d.avgFirstResponseHours == null ? '—' : d.avgFirstResponseHours < 24 ? `${d.avgFirstResponseHours} h` : `${Math.round(d.avgFirstResponseHours / 24 * 10) / 10} T`} />
      </div>

      <div className="row row--between" style={{ marginTop: 26 }}>
        <div className="section-title" style={{ margin: 0 }}>⚡ Synergie-Radar – gleiche Gewerke in der Nähe bündeln</div>
        <Seg value={radius} onChange={setRadius} label="Umkreis" options={[{ value: '1', label: '1 km' }, { value: '3', label: '3 km' }, { value: '10', label: '10 km' }]} />
      </div>
      <div style={{ marginTop: 10 }}>
        {d.synergies.length === 0 ? (
          <div className="card"><p className="subtle">Aktuell keine Bündelungsmöglichkeiten – sobald mehrere offene Tickets desselben Gewerks in nahen Häusern auflaufen, erscheinen sie hier.</p></div>
        ) : (
          <div className="grid grid--3">
            {d.synergies.slice(0, 6).map((s) => (
              <div key={s.category + s.buildings[0]?.id} className="synergy">
                <div className="row row--between">
                  <span style={{ fontSize: 26 }}>{CATEGORY_ICON[s.category]}</span>
                  <span className="badge badge--accent">seit {s.oldestDays} Tagen</span>
                </div>
                <div><div className="synergy__big">{s.ticketCount} × {CATEGORY_LABEL[s.category]}</div><div className="subtle">in {s.buildingCount} {s.buildingCount === 1 ? 'Haus' : 'Häusern'} im Umkreis von {s.radiusKm} km</div></div>
                <div className="subtle">{s.buildings.map((b) => `${b.name} (${b.count})`).join(' · ')}</div>
                <div className="row row--wrap">
                  {canManage && <button className="btn btn--sm btn--accent" onClick={() => setBundleFrom(s)}>Sammeltermin anlegen</button>}
                  <button className="btn btn--sm" onClick={() => nav(`/tickets?category=${s.category}`)}>Tickets</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="grid grid--2" style={{ marginTop: 26 }}>
        <div className="card">
          <div className="card__head"><h3>Neueste offene Tickets</h3><Link to="/tickets" className="subtle">Alle →</Link></div>
          {d.recent.length === 0 ? <Empty icon="🎉" title="Nichts offen" /> : (
            <div className="list">
              {d.recent.map((t) => (
                <Link key={t.id} to={`/tickets/${t.id}`} className="list__item">
                  <div className="list__icon">{CATEGORY_ICON[t.category]}</div>
                  <div className="grow">
                    <div className="list__title">{t.title}</div>
                    <div className="list__meta"><span className="mono">#{t.number}</span><span>{t.buildingName}</span><span>{t.unitLabel ?? (t.commonArea ? COMMON_AREA_LABEL[t.commonArea] : '')}</span><span>{relTime(t.createdAt)}</span></div>
                  </div>
                  <div className="stack" style={{ ['--gap' as string]: '4px', alignItems: 'flex-end' }}><StatusBadge status={t.status} /><PriorityBadge priority={t.priority} /></div>
                </Link>
              ))}
            </div>
          )}
        </div>
        <div className="stack" style={{ ['--gap' as string]: '14px' }}>
          <div className="card">
            <div className="card__head"><h3>Offen nach Gewerk</h3></div>
            {d.byCategory.length === 0 ? <p className="subtle">—</p> : (
              <div className="stack" style={{ ['--gap' as string]: '10px' }}>
                {d.byCategory.map((c) => (
                  <Link key={c.category} to={`/tickets?category=${c.category}`} style={{ textDecoration: 'none' }}>
                    <div className="row row--between" style={{ fontSize: 14 }}><span>{CATEGORY_ICON[c.category]} {CATEGORY_LABEL[c.category]}</span><b className="mono">{c.open}</b></div>
                    <div className="bar" style={{ marginTop: 4 }}><span style={{ width: `${(c.open / maxCat) * 100}%` }} /></div>
                  </Link>
                ))}
              </div>
            )}
          </div>
          <div className="card">
            <div className="card__head"><h3>Häuser mit offenen Tickets</h3><Link to="/buildings" className="subtle">Alle →</Link></div>
            <div className="list">
              {d.byBuilding.filter((b) => b.open > 0).slice(0, 8).map((b) => (
                <Link key={b.id} to={`/buildings/${b.id}`} className="list__item" style={{ padding: '10px 4px' }}>
                  <div className="grow list__title">{b.name}</div>
                  {b.emergencies > 0 && <span className="badge badge--emergency">🚨 {b.emergencies}</span>}
                  <span className="badge">{b.open} offen</span>
                </Link>
              ))}
              {d.byBuilding.every((b) => b.open === 0) && <p className="subtle">Alles ruhig. 🌿</p>}
            </div>
          </div>
        </div>
      </div>
      {bundleFrom && (
        <PostEditor
          onClose={() => setBundleFrom(null)}
          initial={{ kind: 'bundle', category: bundleFrom.category, buildingIds: bundleFrom.buildings.map((b) => b.id), ticketIds: bundleFrom.ticketIds }}
        />
      )}
    </div>
  );
}

function Kpi({ label, value, alert, to }: { label: string; value: number | string; alert?: boolean; to?: string }) {
  const body = (<><div className="kpi__label">{label}</div><div className="kpi__value">{value}</div></>);
  return to ? <Link to={to} className={`card card--link kpi ${alert ? 'kpi--alert' : ''}`}>{body}</Link> : <div className={`card kpi ${alert ? 'kpi--alert' : ''}`}>{body}</div>;
}
