/**
 * Antwortformen der API. Die API baut sie rollenabhängig zusammen –
 * ein Mieter bekommt nie Felder, die er nicht sehen darf (z. B. Melder fremder Tickets).
 */
import type {
  Category,
  CommentVisibility,
  CommonArea,
  PostKind,
  Priority,
  Role,
  TicketStatus,
} from './domain.js';

export interface Me {
  user: { id: string; name: string; email: string; phone: string | null };
  organization: { id: string; name: string; emergencyPhone: string | null };
  role: Role;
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
