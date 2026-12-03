/**
 * Eingabe-Schemas (zod). Jede Anfrage an die API wird hiermit geprüft –
 * dieselben Schemas validieren im Browser die Formulare.
 */
import { z } from 'zod';
import {
  CATEGORIES,
  COMMENT_VISIBILITY,
  COMMON_AREAS,
  POST_KINDS,
  PRIORITIES,
  ROLES,
  TICKET_STATUS,
} from './domain.js';

// Fehlermeldungen auf Deutsch und in Alltagssprache. Eigene Meldungen in den Schemas haben Vorrang,
// für seltene Fälle greift die deutsche Standardübersetzung von zod.
z.config(z.locales.de());
z.config({
  customError: (iss) => {
    if (iss.code === 'invalid_type' && iss.input === undefined) return 'Bitte ausfüllen';
    if (iss.code === 'too_small' && iss.origin === 'string') return Number(iss.minimum) <= 1 ? 'Bitte ausfüllen' : `Mindestens ${iss.minimum} Zeichen`;
    if (iss.code === 'too_big' && iss.origin === 'string') return `Höchstens ${iss.maximum} Zeichen`;
    if (iss.code === 'too_small' && iss.origin === 'number') return `Mindestens ${iss.minimum}`;
    if (iss.code === 'too_big' && iss.origin === 'number') return `Höchstens ${iss.maximum}`;
    if (iss.code === 'too_big' && iss.origin === 'array') return `Höchstens ${iss.maximum} Einträge`;
    if (iss.code === 'invalid_format' && iss.format === 'email') return 'Bitte eine gültige E-Mail-Adresse angeben';
    if (iss.code === 'invalid_format' && iss.format === 'url') return 'Bitte eine gültige Adresse (https://…) angeben';
    if (iss.code === 'invalid_format' && iss.format === 'uuid') return 'Ungültige Auswahl';
    if (iss.code === 'invalid_value') return 'Bitte einen der vorgegebenen Werte wählen';
    return undefined;
  },
});

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));
export const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Datum im Format JJJJ-MM-TT');

// ------------------------------------------------------------------ Auth
export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(1).max(200),
});
export const passwordSchema = z
  .string()
  .min(10, 'Mindestens 10 Zeichen')
  .max(200)
  .refine((p) => /[A-Za-zÄÖÜäöüß]/.test(p) && /\d|[^\w\s]/.test(p), 'Buchstaben und Zahl/Sonderzeichen kombinieren');

export const setupSchema = z.object({
  organizationName: text(120),
  name: text(120),
  email: z.string().trim().toLowerCase().email().max(200),
  password: passwordSchema,
});

export const redeemInviteSchema = z.object({
  /** Toleriert Kleinschreibung, Leerzeichen, fehlende Bindestriche – normalisiert wird serverseitig */
  code: z.string().trim().min(8).max(40),
  name: text(120),
  email: z.string().trim().toLowerCase().email().max(200),
  password: passwordSchema,
  phone: optText(40),
  acceptPrivacy: z.literal(true, { error: 'Bitte Datenschutzhinweise bestätigen' }),
});

export const changePasswordSchema = z.object({ current: z.string().min(1).max(200), next: passwordSchema });

// ------------------------------------------------------------------ Gebäude & Einheiten
export const buildingSchema = z.object({
  name: text(120),
  street: text(160),
  houseNumber: text(20),
  postalCode: z.string().trim().regex(/^\d{4,5}$/, 'PLZ'),
  city: text(120),
  country: z.string().trim().length(2).default('DE'),
  lat: z.number().min(-90).max(90).optional().nullable(),
  lon: z.number().min(-180).max(180).optional().nullable(),
  floorsAboveGround: z.number().int().min(0).max(80).optional().nullable(),
  yearBuilt: z.number().int().min(1500).max(2100).optional().nullable(),
  notes: optText(4000),
  emergencyPhone: optText(40),
});
export const buildingUpdateSchema = buildingSchema.partial();

export const unitSchema = z.object({
  label: text(40),
  floor: z.number().int().min(-5).max(80).optional().nullable(),
  position: optText(40),
  areaSqm: z.number().min(1).max(2000).optional().nullable(),
  rooms: z.number().min(0.5).max(30).optional().nullable(),
  kind: z.enum(['apartment', 'commercial', 'parking', 'storage']).default('apartment'),
});
export const unitBulkSchema = z.object({
  /** z. B. „3 Etagen × 2 Wohnungen“ → generiert WE 01 … WE 06 */
  floors: z.number().int().min(1).max(40),
  perFloor: z.number().int().min(1).max(20),
  startFloor: z.number().int().min(-2).max(5).default(0),
  prefix: z.string().trim().max(10).default('WE'),
});

/** CSV-/Listenimport: eine Zeile pro Haus. */
export const importRowSchema = z.object({
  name: optText(120),
  street: text(160),
  houseNumber: text(20),
  postalCode: z.string().trim().regex(/^\d{4,5}$/),
  city: text(120),
  units: z.number().int().min(0).max(500).optional().nullable(),
  floors: z.number().int().min(0).max(80).optional().nullable(),
});
export const importSchema = z.object({ rows: z.array(importRowSchema).min(1).max(500), geocode: z.boolean().default(true) });

// ------------------------------------------------------------------ Nutzer & Einladungen
export const inviteCreateSchema = z.object({
  unitId: uuid,
  /** Name/E-Mail nur zur Erinnerung für die Verwaltung (Brief/Mail), optional */
  nameHint: optText(120),
  emailHint: z.string().trim().toLowerCase().email().max(200).optional().nullable(),
  validDays: z.number().int().min(1).max(120).default(30),
  /** Einladung zusätzlich per E-Mail an emailHint senden */
  sendEmail: z.boolean().default(false),
});
export const staffInviteSchema = z.object({
  name: text(120),
  email: z.string().trim().toLowerCase().email().max(200),
  role: z.enum(['admin', 'manager', 'caretaker']),
  password: passwordSchema,
});
export const memberUpdateSchema = z.object({
  role: z.enum(ROLES).optional(),
  active: z.boolean().optional(),
});
export const tenancyEndSchema = z.object({ endDate: isoDate.optional() });

// ------------------------------------------------------------------ Tickets
export const ticketCreateSchema = z
  .object({
    buildingId: uuid,
    unitId: uuid.optional().nullable(),
    commonArea: z.enum(COMMON_AREAS).optional().nullable(),
    room: optText(80),
    category: z.enum(CATEGORIES),
    title: text(140),
    description: z.string().trim().max(5000).default(''),
    priority: z.enum(PRIORITIES).default('normal'),
    /** Darf ein Handwerker in Abwesenheit mit Schlüssel rein? */
    accessPermission: z.boolean().default(false),
    availability: optText(500),
    /** Mieter meldet sich auf einen Sammeltermin der Pinnwand */
    boardPostId: uuid.optional().nullable(),
  })
  .refine((t) => !!t.unitId !== !!t.commonArea, {
    message: 'Entweder eine Wohnung oder einen Gemeinschaftsbereich wählen',
    path: ['commonArea'],
  });

export const ticketUpdateSchema = z.object({
  status: z.enum(TICKET_STATUS).optional(),
  priority: z.enum(PRIORITIES).optional(),
  category: z.enum(CATEGORIES).optional(),
  assigneeId: uuid.optional().nullable(),
  contractor: optText(160),
  scheduledAt: z.string().datetime({ offset: true }).optional().nullable(),
  dueDate: isoDate.optional().nullable(),
  costEstimate: z.number().min(0).max(10_000_000).optional().nullable(),
  internalNote: optText(4000),
});

export const ticketPublishSchema = z.object({
  isPublic: z.boolean(),
  /** Neutral formulierter Text für alle Mieter – ohne Namen, ohne Wohnungsnummer */
  publicTitle: optText(140),
  publicDescription: optText(2000),
  /** Welche Fotos auch öffentlich zu sehen sind (Standard: keine) */
  publicAttachmentIds: z.array(uuid).max(20).default([]),
});

export const commentCreateSchema = z.object({
  body: text(5000),
  visibility: z.enum(COMMENT_VISIBILITY).default('reporter'),
});

export const ticketListQuery = z.object({
  status: z.enum(['open', 'all', ...TICKET_STATUS]).default('open'),
  buildingId: uuid.optional(),
  category: z.enum(CATEGORIES).optional(),
  q: z.string().trim().max(100).optional(),
  scope: z.enum(['mine', 'public', 'all']).default('all'),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

// ------------------------------------------------------------------ Pinnwand
export const boardPostSchema = z.object({
  buildingIds: z.array(uuid).min(1).max(200),
  kind: z.enum(POST_KINDS),
  title: text(140),
  body: z.string().trim().max(5000).default(''),
  /** Sammeltermin: welches Gewerk, wann kommt die Firma, bis wann melden */
  category: z.enum(CATEGORIES).optional().nullable(),
  contractor: optText(160),
  eventDate: isoDate.optional().nullable(),
  respondUntil: isoDate.optional().nullable(),
  pinned: z.boolean().default(false),
  expiresAt: isoDate.optional().nullable(),
});
export const boardPostUpdateSchema = boardPostSchema.partial().extend({ archived: z.boolean().optional() });

export type LoginInput = z.infer<typeof loginSchema>;
export type BuildingInput = z.infer<typeof buildingSchema>;
export type UnitInput = z.infer<typeof unitSchema>;
export type TicketCreateInput = z.infer<typeof ticketCreateSchema>;
export type TicketUpdateInput = z.infer<typeof ticketUpdateSchema>;
export type TicketPublishInput = z.infer<typeof ticketPublishSchema>;
export type CommentCreateInput = z.infer<typeof commentCreateSchema>;
export type BoardPostInput = z.infer<typeof boardPostSchema>;
export type ImportRow = z.infer<typeof importRowSchema>;

// ------------------------------------------------------------------ Plattform, Team, Passwort, SSO
const email = z.string().trim().toLowerCase().email().max(200);
/** Einmal-Token aus Links (base64url) */
export const tokenSchema = z.string().trim().min(20).max(100).regex(/^[A-Za-z0-9_-]+$/);

export const forgotPasswordSchema = z.object({ email });
export const resetPasswordSchema = z.object({ token: tokenSchema, password: passwordSchema });

export const staffInviteCreateSchema = z.object({
  email,
  nameHint: optText(120),
  role: z.enum(['admin', 'manager', 'caretaker']),
  validDays: z.number().int().min(1).max(30).default(7),
});
export const acceptInviteNewSchema = z.object({
  token: tokenSchema,
  name: text(120),
  phone: optText(40),
  password: passwordSchema,
  acceptPrivacy: z.literal(true, { error: 'Bitte Datenschutzhinweise bestätigen' }),
});

export const orgInviteCreateSchema = z.object({
  orgName: text(120),
  email,
  contactName: optText(120),
  trialDays: z.number().int().min(0).max(365).default(30),
  validDays: z.number().int().min(1).max(60).default(14),
});
export const onboardingAcceptNewSchema = acceptInviteNewSchema.extend({ orgName: text(120) });
export const onboardingAcceptExistingSchema = z.object({ token: tokenSchema, orgName: text(120) });

export const platformOrgUpdateSchema = z.object({
  status: z.enum(['trial', 'active', 'suspended']).optional(),
  trialEndsAt: isoDate.optional(),
  name: z.string().trim().min(1).max(120).optional(),
});

const domain = z.string().trim().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'Domain wie firma.de');
export const ssoConfigSchema = z.object({
  enabled: z.boolean(),
  label: z.string().trim().min(1).max(60).default('Firmenkonto'),
  issuer: z.string().trim().url().max(300),
  clientId: z.string().trim().min(1).max(300),
  /** leer lassen = bisheriges Secret behalten */
  clientSecret: z.string().max(500).optional().nullable(),
  allowedDomains: z.array(domain).min(1, 'Mindestens eine E-Mail-Domain').max(20),
  autoProvision: z.boolean().default(false),
  defaultRole: z.enum(['manager', 'caretaker']).default('caretaker'),
});

// ------------------------------------------------------------------ Termine
const dt = z.string().datetime({ offset: true });
const apptTimes = <T extends { startsAt?: string; endsAt?: string }>(v: T) =>
  !v.startsAt || !v.endsAt || (new Date(v.endsAt) > new Date(v.startsAt) && +new Date(v.endsAt) - +new Date(v.startsAt) <= 14 * 86400_000);

export const appointmentCreateSchema = z
  .object({
    ticketId: uuid.optional().nullable(),
    buildingId: uuid.optional().nullable(),
    /** Für alle Teilnehmenden sichtbar – neutral formulieren */
    title: text(140),
    contractor: optText(120),
    note: optText(1000),
    startsAt: dt,
    endsAt: dt,
    /** true: „Passt / Passt nicht“ erbitten · false: nur informieren */
    needsConfirmation: z.boolean().default(true),
    participantIds: z.array(uuid).max(300).default([]),
    notify: z.boolean().default(true),
  })
  .refine((v) => !!v.ticketId || !!v.buildingId, { message: 'Ticket oder Haus angeben', path: ['buildingId'] })
  .refine(apptTimes, { message: 'Ende muss nach dem Beginn liegen (höchstens 14 Tage)', path: ['endsAt'] });

export const appointmentUpdateSchema = z
  .object({
    title: text(140).optional(),
    contractor: optText(120),
    note: optText(1000),
    startsAt: dt.optional(),
    endsAt: dt.optional(),
    needsConfirmation: z.boolean().optional(),
    addParticipantIds: z.array(uuid).max(300).default([]),
    removeParticipantIds: z.array(uuid).max(300).default([]),
    notify: z.boolean().default(true),
  })
  .refine(apptTimes, { message: 'Ende muss nach dem Beginn liegen (höchstens 14 Tage)', path: ['endsAt'] });

export const appointmentRespondSchema = z.object({
  answer: z.enum(['accepted', 'declined']),
  note: optText(500),
});

export const appointmentListQuery = z.object({
  from: dt.optional(),
  to: dt.optional(),
  ticketId: uuid.optional(),
  buildingId: uuid.optional(),
  includeCancelled: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
});
