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
import { ForgotPage, OnboardingPage, ResetPage, TeamInvitePage } from './pages/common/Account';
import { PlatformConsole } from './pages/platform/Console';
import { ApptLinkPage, StaffCalendarPage, TenantAppointmentsPage, useMyAppointments } from './pages/common/Appointments';

// three.js nur laden, wenn der Zwilling geöffnet wird
const HousePage = lazy(() => import('./pages/common/House'));

/** Einmal-Links aus E-Mails – funktionieren angemeldet wie abgemeldet */
const LINK_PAGES = /^\/(reset|team|onboarding|termin)\/[^/]+$/;

export function App() {
  const { me, session, loading, staff, operatorOnly } = useAuth();
  const loc = useLocation();
  if (loading) return <Loading />;
  if (LINK_PAGES.test(loc.pathname)) {
    return (
      <Routes>
        <Route path="/reset/:token" element={<ResetPage />} />
        <Route path="/team/:token" element={<TeamInvitePage />} />
        <Route path="/onboarding/:token" element={<OnboardingPage />} />
        <Route path="/termin/:token" element={<ApptLinkPage />} />
      </Routes>
    );
  }
  if (!session) {
    return (
      <Routes>
        <Route path="/setup" element={<SetupPage />} />
        <Route path="/forgot" element={<ForgotPage />} />
        <Route path="/join" element={<JoinPage />} />
        <Route path="/join/:code" element={<JoinPage />} />
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }
  if (operatorOnly || !me) {
    return (
      <OperatorShell>
        <Routes>
          <Route path="/platform" element={<PlatformConsole />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="*" element={<Navigate to="/platform" replace />} />
        </Routes>
      </OperatorShell>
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
          <Route path="/calendar" element={<StaffCalendarPage />} />
          <Route path="/buildings" element={<BuildingsPage />} />
          <Route path="/buildings/:id" element={<BuildingDetail />} />
          <Route path="/house/:id" element={house} />
          <Route path="/board" element={<BoardPage />} />
          <Route path="/board/:id" element={<BoardPostPage />} />
          <Route path="/people" element={<PeoplePage />} />
          <Route path="/import" element={<ImportPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          {session.isOperator && <Route path="/platform" element={<PlatformConsole />} />}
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
        <Route path="/termine" element={<TenantAppointmentsPage />} />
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
  const { me, canManage, isOperator } = useAuth();
  const { data: dash } = useQuery({ queryKey: ['dashboard-badge'], queryFn: () => api.get<{ counts: { new: number } }>('/api/dashboard'), refetchInterval: 60_000 });
  const items: Array<{ to: string; icon: string; label: string; badge?: number; show?: boolean }> = [
    { to: '/', icon: '◎', label: 'Cockpit' },
    { to: '/tickets', icon: '🎫', label: 'Tickets', badge: dash?.counts.new },
    { to: '/calendar', icon: '📅', label: 'Kalender' },
    { to: '/buildings', icon: '🏢', label: 'Häuser' },
    { to: '/board', icon: '📌', label: 'Pinnwand' },
    { to: '/people', icon: '👥', label: 'Personen' },
    { to: '/import', icon: '⇪', label: 'Import', show: canManage },
    { to: '/settings', icon: '⚙︎', label: 'Einstellungen' },
    { to: '/platform', icon: '🛡️', label: 'Betreiber-Konsole', show: isOperator },
  ];
  return (
    <div className="shell shell--staff">
      <nav className="sidenav" aria-label="Hauptnavigation">
        <Link to="/" className="brand">
          <img src="/icon.svg" alt="" />
          <div>Hauslotse<small>{me!.organization.name}</small></div>
        </Link>
        <OrgSwitcher />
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
        <main>
          <TrialNotice />
          {children}
        </main>
        <nav className="tabbar tabbar--staff" aria-label="Navigation">
          <Tab to="/" icon="◎" label="Cockpit" end />
          <Tab to="/tickets" icon="🎫" label="Tickets" dot={!!dash?.counts.new} />
          <Tab to="/calendar" icon="📅" label="Kalender" />
          <Tab to="/buildings" icon="🏢" label="Häuser" />
          <Tab to="/board" icon="📌" label="Pinnwand" />
          <Tab to="/settings" icon="⚙︎" label="Mehr" />
        </nav>
      </div>
    </div>
  );
}

/** Hinweis an das Team, solange die Verwaltung in der Testphase ist (die letzten 14 Tage) */
function TrialNotice() {
  const { me } = useAuth();
  const end = me?.organization.trialEndsAt;
  if (!end) return null;
  const today = new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' }));
  const days = Math.round((new Date(end).getTime() - today.getTime()) / 86_400_000);
  if (days > 14 || days < 0) return null;
  const date = new Date(end).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  return (
    <div className="trial-notice">
      <div className={`banner ${days <= 3 ? 'banner--danger' : 'banner--warn'}`} role="status">
        <span className="banner__icon" aria-hidden>⏳</span>
        <div>
          <strong>{days === 0 ? 'Ihre Testphase endet heute.' : `Ihre Testphase endet in ${days} ${days === 1 ? 'Tag' : 'Tagen'} (${date}).`}</strong>{' '}
          <span className="hide-mobile">Danach ist das Portal für Ihr Team und Ihre Mieter:innen gesperrt, Ihre Daten bleiben erhalten. </span>
          Zum Verlängern wenden Sie sich bitte an den Anbieter von Hauslotse.
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Betreiber:in ohne Verwaltungskontext
function OperatorShell({ children }: { children: ReactNode }) {
  const { session, logout } = useAuth();
  return (
    <div className="shell shell--staff">
      <nav className="sidenav" aria-label="Hauptnavigation">
        <Link to="/platform" className="brand">
          <img src="/icon.svg" alt="" />
          <div>Hauslotse<small>Betrieb</small></div>
        </Link>
        <OrgSwitcher />
        <NavLink to="/platform" className="navlink"><span className="navlink__icon" aria-hidden>🛡️</span>Betreiber-Konsole</NavLink>
        <NavLink to="/profile" className="navlink"><span className="navlink__icon" aria-hidden>☺</span>Profil</NavLink>
        <div className="sidenav__foot">
          <div className="row row--between">
            <div className="row" style={{ gap: 8 }}>
              <Avatar name={session!.user.name} />
              <div style={{ lineHeight: 1.2 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{session!.user.name}</div>
                <div className="subtle" style={{ fontSize: 12 }}>Betreiber:in</div>
              </div>
            </div>
            <button className="btn btn--sm btn--ghost" onClick={() => void logout()}>Abmelden</button>
          </div>
        </div>
      </nav>
      <div style={{ minWidth: 0 }}>
        <header className="topbar-mobile">
          <Link to="/platform" className="brand grow"><img src="/icon.svg" alt="" />Betrieb</Link>
          <OrgSwitcher compact />
        </header>
        <main>{children}</main>
      </div>
    </div>
  );
}

/** Wechsel zwischen Verwaltungen (und für Betreiber:innen: in die Konsole). Lädt alle Daten neu. */
export function OrgSwitcher({ compact }: { compact?: boolean }) {
  const { session, me, switchOrg } = useAuth();
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  if (!session) return null;
  const orgs = session.organizations;
  if (orgs.length + (session.isOperator ? 1 : 0) < 2) return null;
  const current = me?.organization.id ?? '';
  return (
    <label className={compact ? '' : 'orgswitch'} style={compact ? undefined : { display: 'block', margin: '0 10px 12px' }}>
      <span className="sr-only">Verwaltung wechseln</span>
      <select
        className="input"
        style={{ height: 36, fontSize: 13.5 }}
        value={current}
        disabled={busy}
        onChange={async (e) => {
          const v = e.target.value;
          setBusy(true);
          try {
            await switchOrg(v === '' ? null : v);
            nav(v === '' ? '/platform' : '/', { replace: true });
          } finally {
            setBusy(false);
          }
        }}
      >
        {session.isOperator && <option value="">🛡️ Betreiber-Konsole</option>}
        {orgs.map((o) => <option key={o.id} value={o.id}>{o.name} · {ROLE_LABEL[o.role]}</option>)}
      </select>
    </label>
  );
}

// ------------------------------------------------------------------ Mieter
function TenantShell({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const loc = useLocation();
  const { data = [] } = useNotifications();
  const unread = data.filter((n) => !n.read).length;
  const appts = useMyAppointments();
  const waiting = (appts.data ?? []).some((a) => a.status === 'planned' && a.needsConfirmation && a.myResponse === 'pending' && new Date(a.endsAt) > new Date());
  const hideTabs = loc.pathname === '/report';
  return (
    <div className="shell">
      <header className="topbar-mobile" style={{ display: 'flex' }}>
        <Link to="/" className="brand grow">
          <img src="/icon.svg" alt="" />
          <div>Hauslotse<small>{me!.organization.name}</small></div>
        </Link>
        <Bell />
        <Link to="/profile" aria-label="Profil" style={{ marginLeft: 6 }}><Avatar name={me!.user.name} size={36} /></Link>
      </header>
      <main>{children}</main>
      {!hideTabs && (
        <nav className="tabbar" aria-label="Navigation">
          <Tab to="/" icon="⌂" label="Start" end />
          <Tab to="/tickets" icon="🎫" label="Meldungen" dot={unread > 0} />
          <Tab to="/report" icon="+" label="Melden" primary />
          <Tab to="/termine" icon="📅" label="Termine" dot={waiting} />
          <Tab to="/board" icon="📌" label="Pinnwand" />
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
