import { lazy, Suspense, useState, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ROLE_LABEL, type NotificationDTO } from '@hauslotse/shared';
import { useAuth } from './lib/auth';
import { api } from './lib/api';
import { relTime } from './lib/format';
import { Loading } from './ui';
import { LoginPage } from './pages/common/Login';
import { SetupPage } from './pages/common/Setup';
import { JoinPage } from './pages/common/Join';
import { ProfilePage } from './pages/common/Profile';
import { TicketDetailPage } from './pages/common/TicketDetail';
import { BoardPage, BoardPostPage } from './pages/common/Board';
import { TenantHome } from './pages/tenant/Home';
import { ReportWizard } from './pages/tenant/Report';
import { TenantTickets } from './pages/tenant/Tickets';
import { Dashboard } from './pages/staff/Dashboard';
import { Inbox } from './pages/staff/Inbox';
import { BuildingsPage } from './pages/staff/Buildings';
import { BuildingDetail } from './pages/staff/BuildingDetail';
import { PeoplePage } from './pages/staff/People';
import { ImportPage } from './pages/staff/Import';
import { SettingsPage } from './pages/staff/Settings';

// three.js nur laden, wenn der Zwilling geöffnet wird
const HousePage = lazy(() => import('./pages/common/House'));

export function App() {
  const { me, loading, staff } = useAuth();
  if (loading) return <Loading />;
  if (!me) {
    return (
      <Routes>
        <Route path="/setup" element={<SetupPage />} />
        <Route path="/join" element={<JoinPage />} />
        <Route path="/join/:code" element={<JoinPage />} />
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }
  const house = (
    <Suspense fallback={<Loading />}>
      <HousePage />
    </Suspense>
  );
  if (staff) {
    return (
      <StaffShell>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/tickets" element={<Inbox />} />
          <Route path="/tickets/:id" element={<TicketDetailPage />} />
          <Route path="/buildings" element={<BuildingsPage />} />
          <Route path="/buildings/:id" element={<BuildingDetail />} />
          <Route path="/house/:id" element={house} />
          <Route path="/board" element={<BoardPage />} />
          <Route path="/board/:id" element={<BoardPostPage />} />
          <Route path="/people" element={<PeoplePage />} />
          <Route path="/import" element={<ImportPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/join" element={<JoinPage />} />
          <Route path="/join/:code" element={<JoinPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </StaffShell>
    );
  }
  return (
    <TenantShell>
      <Routes>
        <Route path="/" element={<TenantHome />} />
        <Route path="/report" element={<ReportWizard />} />
        <Route path="/tickets" element={<TenantTickets />} />
        <Route path="/tickets/:id" element={<TicketDetailPage />} />
        <Route path="/board" element={<BoardPage />} />
        <Route path="/board/:id" element={<BoardPostPage />} />
        <Route path="/house/:id" element={house} />
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/join" element={<JoinPage />} />
        <Route path="/join/:code" element={<JoinPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </TenantShell>
  );
}

// ------------------------------------------------------------------ Benachrichtigungen
export function useNotifications() {
  return useQuery({
    queryKey: ['notifications'],
    queryFn: () => api.get<NotificationDTO[]>('/api/notifications'),
    refetchInterval: 30_000,
  });
}

function Bell() {
  const [open, setOpen] = useState(false);
  const { data = [] } = useNotifications();
  const qc = useQueryClient();
  const nav = useNavigate();
  const unread = data.filter((n) => !n.read).length;
  const markAll = async () => {
    await api.post('/api/notifications/read', {});
    await qc.invalidateQueries({ queryKey: ['notifications'] });
  };
  return (
    <div style={{ position: 'relative' }}>
      <button className="iconbtn" aria-label={`Benachrichtigungen (${unread} ungelesen)`} onClick={() => setOpen((o) => !o)}>
        🔔{unread > 0 && <span className="tab__dot" style={{ top: 4, right: 4 }} />}
      </button>
      {open && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 50 }} onClick={() => setOpen(false)} />
          <div className="card" style={{ position: 'absolute', right: 0, top: 46, width: 'min(380px, 90vw)', zIndex: 51, maxHeight: '70dvh', overflow: 'auto', padding: 10 }}>
            <div className="row row--between" style={{ padding: '4px 6px 8px' }}>
              <h3>Benachrichtigungen</h3>
              {unread > 0 && <button className="btn btn--ghost btn--sm" onClick={markAll}>Alle gelesen</button>}
            </div>
            {data.length === 0 && <p className="subtle" style={{ padding: 10 }}>Noch nichts Neues.</p>}
            {data.map((n) => (
              <button
                key={n.id}
                className="list__item"
                style={{ width: '100%', border: 0, background: n.read ? 'transparent' : 'var(--accent-soft)', borderRadius: 10, padding: 10, cursor: 'pointer', textAlign: 'left' }}
                onClick={async () => {
                  setOpen(false);
                  if (!n.read) void api.post('/api/notifications/read', { ids: [n.id] }).then(() => qc.invalidateQueries({ queryKey: ['notifications'] }));
                  if (n.link) nav(n.link);
                }}
              >
                <div className="grow">
                  <div className="list__title" style={{ fontSize: 14 }}>{n.title}</div>
                  {n.body && <div className="subtle" style={{ marginTop: 2 }}>{n.body}</div>}
                  <div className="subtle" style={{ fontSize: 12, marginTop: 2 }}>{relTime(n.createdAt)}</div>
                </div>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Verwaltung
function StaffShell({ children }: { children: ReactNode }) {
  const { me, canManage } = useAuth();
  const { data: dash } = useQuery({ queryKey: ['dashboard-badge'], queryFn: () => api.get<{ counts: { new: number } }>('/api/dashboard'), refetchInterval: 60_000 });
  const items: Array<{ to: string; icon: string; label: string; badge?: number; show?: boolean }> = [
    { to: '/', icon: '◎', label: 'Cockpit' },
    { to: '/tickets', icon: '🎫', label: 'Tickets', badge: dash?.counts.new },
    { to: '/buildings', icon: '🏢', label: 'Häuser' },
    { to: '/board', icon: '📌', label: 'Pinnwand' },
    { to: '/people', icon: '👥', label: 'Personen' },
    { to: '/import', icon: '⇪', label: 'Import', show: canManage },
    { to: '/settings', icon: '⚙︎', label: 'Einstellungen' },
  ];
  return (
    <div className="shell shell--staff">
      <nav className="sidenav" aria-label="Hauptnavigation">
        <Link to="/" className="brand">
          <img src="/icon.svg" alt="" />
          <div>Hauslotse<small>{me!.organization.name}</small></div>
        </Link>
        {items.filter((i) => i.show !== false).map((i) => (
          <NavLink key={i.to} to={i.to} end={i.to === '/'} className="navlink">
            <span className="navlink__icon" aria-hidden>{i.icon}</span>{i.label}
            {!!i.badge && <span className="navlink__badge">{i.badge}</span>}
          </NavLink>
        ))}
        <div className="sidenav__foot">
          <div className="row row--between">
            <Link to="/profile" className="row" style={{ textDecoration: 'none', gap: 8 }}>
              <Avatar name={me!.user.name} />
              <div style={{ lineHeight: 1.2 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{me!.user.name}</div>
                <div className="subtle" style={{ fontSize: 12 }}>{ROLE_LABEL[me!.role]}</div>
              </div>
            </Link>
            <Bell />
          </div>
        </div>
      </nav>
      <div style={{ minWidth: 0 }}>
        <header className="topbar-mobile">
          <Link to="/" className="brand grow"><img src="/icon.svg" alt="" />Hauslotse</Link>
          <Bell />
        </header>
        <main>{children}</main>
        <nav className="tabbar tabbar--staff" aria-label="Navigation">
          <Tab to="/" icon="◎" label="Cockpit" end />
          <Tab to="/tickets" icon="🎫" label="Tickets" dot={!!dash?.counts.new} />
          <Tab to="/buildings" icon="🏢" label="Häuser" />
          <Tab to="/board" icon="📌" label="Pinnwand" />
          <Tab to="/settings" icon="⚙︎" label="Mehr" />
        </nav>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Mieter
function TenantShell({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const loc = useLocation();
  const { data = [] } = useNotifications();
  const unread = data.filter((n) => !n.read).length;
  const hideTabs = loc.pathname === '/report';
  return (
    <div className="shell">
      <header className="topbar-mobile" style={{ display: 'flex' }}>
        <Link to="/" className="brand grow">
          <img src="/icon.svg" alt="" />
          <div>Hauslotse<small>{me!.organization.name}</small></div>
        </Link>
        <Bell />
      </header>
      <main>{children}</main>
      {!hideTabs && (
        <nav className="tabbar" aria-label="Navigation">
          <Tab to="/" icon="⌂" label="Start" end />
          <Tab to="/tickets" icon="🎫" label="Meldungen" dot={unread > 0} />
          <Tab to="/report" icon="+" label="Melden" primary />
          <Tab to="/board" icon="📌" label="Pinnwand" />
          <Tab to="/profile" icon="☺" label="Profil" />
        </nav>
      )}
    </div>
  );
}

function Tab({ to, icon, label, end, primary, dot }: { to: string; icon: string; label: string; end?: boolean; primary?: boolean; dot?: boolean }) {
  return (
    <NavLink to={to} end={end} className={`tab ${primary ? 'tab--primary' : ''}`}>
      <span className="tab__icon" aria-hidden>{icon}</span>
      {label}
      {dot && <span className="tab__dot" />}
    </NavLink>
  );
}

export function Avatar({ name, size = 34 }: { name: string; size?: number }) {
  const initials = name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return (
    <span aria-hidden style={{ width: size, height: size, borderRadius: size / 2.6, display: 'inline-grid', placeItems: 'center', background: `hsl(${h} 35% 88%)`, color: `hsl(${h} 40% 28%)`, fontWeight: 700, fontSize: size * 0.38, flex: 'none' }}>
      {initials}
    </span>
  );
}
