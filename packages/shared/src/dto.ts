/**
 * Antwortformen der API. Die API baut sie rollenabhängig zusammen –
 * ein Mieter bekommt nie Felder, die er nicht sehen darf (z. B. Melder fremder Tickets).
 */
import type {
  ApptChannel,
  ApptResponse,
  ApptStatus,
  Category,
  CommentVisibility,
  CommonArea,
  PostKind,
  Priority,
  Role,
  TicketStatus,
} from './domain.js';

export interface OrgMembershipDTO { id: string; name: string; role: Role; current: boolean }

export interface UserPrefs {
  emailNotifications: boolean;
  /** Kanal für Terminanfragen, -änderungen und Erinnerungen */
  apptChannel: ApptChannel;
  /** Bestätigte SMS-Nummer (nur für die Person selbst sichtbar) */
  smsPhone: string | null;
}

export interface Me {
  operatorOnly?: false;
  user: { id: string; name: string; email: string; phone: string | null } & UserPrefs;
  /** trialEndsAt nur für Mitarbeiter:innen einer Verwaltung in der Testphase (sonst null) */
  organization: { id: string; name: string; emergencyPhone: string | null; smsEnabled: boolean; trialEndsAt: string | null };
  /** Was dieser Server kann (z. B. SMS-Anbieter eingerichtet) */
  features: { sms: boolean };
  role: Role;
  /** Betreiber:in der Plattform (Zugang zur Betreiber-Konsole) */
  isOperator: boolean;
  /** Alle Verwaltungen, in denen die Person Mitglied ist (für den Wechsler) */
  organizations: OrgMembershipDTO[];
  /** Nur Mieter: ihre aktuellen Wohnungen */
  tenancies: Array<{ id: string; unitId: string; unitLabel: string; unitFloor: number | null; buildingId: string; buildingName: string; address: string }>;
  csrfToken: string;
}

export interface BuildingDTO {
  id: string;
  name: string;
  street: string;
  houseNumber: string;
  postalCode: string;
  city: string;
  country: string;
  address: string;
  lat: number | null;
  lon: number | null;
  floorsAboveGround: number | null;
  yearBuilt: number | null;
  notes: string | null;
  emergencyPhone: string | null;
  hasContext: boolean;
  stats?: { units: number; tenants: number; openTickets: number; emergencies: number };
}

export interface UnitDTO {
  id: string;
  buildingId: string;
  label: string;
  floor: number | null;
  position: string | null;
  areaSqm: number | null;
  rooms: number | null;
  kind: 'apartment' | 'commercial' | 'parking' | 'storage';
  tenants?: Array<{ tenancyId: string; userId: string; name: string; email: string; since: string }>;
  pendingInvites?: number;
  openTickets?: number;
}

export interface AttachmentDTO {
  id: string;
  url: string;
  thumbUrl: string;
  width: number | null;
  height: number | null;
  isPublic: boolean;
  createdAt: string;
}

export interface CommentDTO {
  id: string;
  body: string;
  visibility: CommentVisibility;
  createdAt: string;
  /** Für Mieter: Name der Ansprechperson der Verwaltung, „Sie“ oder „Nachbar:in“ – nie der Name anderer Mieter */
  author: { id: string | null; name: string; isStaff: boolean; isMine: boolean };
}

export interface TicketEventDTO {
  id: string;
  type: string;
  createdAt: string;
  data: Record<string, unknown>;
  actorName: string;
}

export interface TicketDTO {
  id: string;
  number: number;
  buildingId: string;
  buildingName: string;
  unitId: string | null;
  unitLabel: string | null;
  commonArea: CommonArea | null;
  room: string | null;
  category: Category;
  title: string;
  description: string;
  status: TicketStatus;
  priority: Priority;
  isPublic: boolean;
  publicTitle: string | null;
  publicDescription: string | null;
  createdAt: string;
  updatedAt: string;
  /** true, wenn der anfragende Nutzer den Schaden gemeldet hat */
  isMine: boolean;
  /** Anzahl Mieter, die „Betrifft mich auch“ geklickt haben */
  affectedCount: number;
  affectedByMe: boolean;
  attachmentCount: number;
  commentCount: number;
  scheduledAt: string | null;
  boardPostId: string | null;
  // --- nur Verwaltung ---
  reporter?: { id: string; name: string; email: string; phone: string | null } | null;
  assignee?: { id: string; name: string } | null;
  contractor?: string | null;
  dueDate?: string | null;
  costEstimate?: number | null;
  accessPermission?: boolean;
  availability?: string | null;
  internalNote?: string | null;
}

export interface TicketDetailDTO extends TicketDTO {
  attachments: AttachmentDTO[];
  comments: CommentDTO[];
  events: TicketEventDTO[];
}

export interface BoardPostDTO {
  id: string;
  kind: PostKind;
  title: string;
  body: string;
  category: Category | null;
  contractor: string | null;
  eventDate: string | null;
  respondUntil: string | null;
  pinned: boolean;
  archived: boolean;
  expiresAt: string | null;
  createdAt: string;
  authorName: string;
  buildings: Array<{ id: string; name: string }>;
  /** Wie viele Tickets wurden zu diesem Sammeltermin gemeldet (Verwaltung: alle, Mieter: eigene) */
  ticketCount: number;
  myTicketCount: number;
  readByMe: boolean;
  readCount?: number;
}

export interface SynergyDTO {
  category: Category;
  ticketCount: number;
  buildingCount: number;
  buildings: Array<{ id: string; name: string; count: number }>;
  radiusKm: number;
  oldestDays: number;
  ticketIds: string[];
}

export interface NotificationDTO {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  createdAt: string;
  read: boolean;
}

export interface MemberDTO {
  userId: string;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  active: boolean;
  lastLoginAt: string | null;
  units: Array<{ unitId: string; unitLabel: string; buildingName: string }>;
}

export interface InviteDTO {
  id: string;
  unitId: string;
  unitLabel: string;
  buildingName: string;
  address: string;
  nameHint: string | null;
  emailHint: string | null;
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
  /** Nur direkt nach dem Erstellen – danach liegt der Code nur noch als Hash vor */
  code?: string;
}

export interface DashboardDTO {
  counts: { open: number; new: number; emergencies: number; overdue: number; resolvedLast30: number; buildings: number; tenants: number };
  avgFirstResponseHours: number | null;
  byCategory: Array<{ category: Category; open: number }>;
  byBuilding: Array<{ id: string; name: string; open: number; emergencies: number }>;
  synergies: SynergyDTO[];
  recent: TicketDTO[];
}

/** Sitzung einer Betreiber:in ohne eigene Verwaltung */
export interface OperatorMe {
  operatorOnly: true;
  user: { id: string; name: string; email: string; phone: string | null } & UserPrefs;
  isOperator: true;
  organizations: OrgMembershipDTO[];
  csrfToken: string;
}
export type Session = Me | OperatorMe;

export type OrgStatus = 'trial' | 'active' | 'suspended';

export interface PlatformOrgDTO {
  id: string;
  name: string;
  status: OrgStatus;
  /** Nur bei gesperrten Verwaltungen: von Hand gesperrt oder Testphase abgelaufen */
  suspendedReason: 'manual' | 'trial_expired' | null;
  trialEndsAt: string | null;
  createdAt: string;
  contactEmail: string | null;
  admins: Array<{ name: string; email: string }>;
  stats: { buildings: number; units: number; tenants: number; staff: number; openTickets: number; tickets30d: number };
  lastActivity: string | null;
}

export interface OrgInviteDTO {
  id: string;
  orgName: string;
  email: string;
  contactName: string | null;
  trialDays: number;
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
  createdOrgId: string | null;
  createdAt: string;
  /** nur direkt nach dem Erstellen */
  link?: string;
}

export interface StaffInviteDTO {
  id: string;
  email: string;
  nameHint: string | null;
  role: 'admin' | 'manager' | 'caretaker';
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  link?: string;
}

export interface InvitePreviewDTO {
  orgName: string;
  email: string;
  role?: string;
  contactName?: string | null;
  valid: boolean;
  reason: string | null;
  accountExists: boolean;
}

export interface SsoConfigDTO {
  configured: boolean;
  enabled: boolean;
  label: string;
  issuer: string;
  clientId: string;
  hasSecret: boolean;
  allowedDomains: string[];
  autoProvision: boolean;
  defaultRole: 'manager' | 'caretaker';
  redirectUri: string;
}

// ------------------------------------------------------------------ Termine
export interface AppointmentParticipantDTO {
  userId: string;
  name: string;
  unitLabel: string | null;
  response: ApptResponse;
  responseNote: string | null;
  respondedAt: string | null;
  responseVia: 'portal' | 'link' | null;
  /** gewählter Kanal – „none“ heißt: die Verwaltung muss ggf. anrufen */
  channel: ApptChannel;
  phone: string | null;
  notifiedAt: string | null;
  remindedAt: string | null;
}

export interface AppointmentDTO {
  id: string;
  ticketId: string | null;
  ticketNumber: number | null;
  buildingId: string | null;
  buildingName: string;
  address: string;
  title: string;
  contractor: string | null;
  note: string | null;
  startsAt: string;
  endsAt: string;
  needsConfirmation: boolean;
  status: ApptStatus;
  sequence: number;
  updatedAt: string;
  /** Mieter:in: eigene Wohnung und eigene Antwort */
  unitLabel?: string | null;
  myResponse?: ApptResponse;
  myResponseNote?: string | null;
  /** Verwaltung: alle Teilnehmenden mit Antwort */
  participants?: AppointmentParticipantDTO[];
  counts?: { accepted: number; declined: number; pending: number };
  createdByName?: string | null;
}

export interface ApptCandidateDTO {
  userId: string;
  name: string;
  unitId: string | null;
  unitLabel: string | null;
  /** Warum vorgeschlagen: Melder:in, gleiche Wohnung, „betrifft mich auch“ */
  reasons: Array<'reporter' | 'unit' | 'affected'>;
  channel: ApptChannel;
}

/** Antwortseite aus Mail/SMS (ohne Anmeldung) */
export interface ApptLinkDTO {
  orgName: string;
  name: string;
  title: string;
  contractor: string | null;
  note: string | null;
  startsAt: string;
  endsAt: string;
  needsConfirmation: boolean;
  status: ApptStatus;
  address: string;
  unitLabel: string | null;
  response: ApptResponse;
  responseNote: string | null;
  emergencyPhone: string | null;
  past: boolean;
}
