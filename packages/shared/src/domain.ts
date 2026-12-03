/**
 * Domänenmodell – die gemeinsame Sprache von API und Oberfläche.
 * Alle Werte sind stabile Schlüssel (in der Datenbank gespeichert); die Labels
 * sind nur Anzeige und dürfen sich ändern.
 */

// ------------------------------------------------------------------ Rollen
/**
 * admin     – Inhaber/Geschäftsführung der Verwaltung, darf alles inkl. Nutzerverwaltung
 * manager   – Objektbetreuer/Verwalter: Gebäude, Tickets, Pinnwand, Einladungen
 * caretaker – Hausmeister: Tickets bearbeiten und kommentieren, Pinnwand lesen
 * tenant    – Mieter: eigene Tickets, öffentliche Hinweise und Pinnwand seiner Häuser
 */
export const ROLES = ['admin', 'manager', 'caretaker', 'tenant'] as const;
export type Role = (typeof ROLES)[number];
export const STAFF_ROLES: readonly Role[] = ['admin', 'manager', 'caretaker'];
export const isStaff = (r: Role | null | undefined): boolean => !!r && STAFF_ROLES.includes(r);
export const ROLE_LABEL: Record<Role, string> = {
  admin: 'Administrator',
  manager: 'Verwalter',
  caretaker: 'Hausmeister',
  tenant: 'Mieter',
};

// ------------------------------------------------------------------ Tickets
export const TICKET_STATUS = [
  'new',
  'acknowledged',
  'scheduled',
  'in_progress',
  'waiting',
  'resolved',
  'closed',
  'rejected',
] as const;
export type TicketStatus = (typeof TICKET_STATUS)[number];
export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = {
  new: 'Neu',
  acknowledged: 'Gesehen',
  scheduled: 'Termin geplant',
  in_progress: 'In Arbeit',
  waiting: 'Wartet (Material/Rückmeldung)',
  resolved: 'Erledigt',
  closed: 'Abgeschlossen',
  rejected: 'Abgelehnt',
};
/** Für Mieter verständliche Kurzform. */
export const TICKET_STATUS_TENANT: Record<TicketStatus, string> = {
  new: 'Eingegangen',
  acknowledged: 'Bekannt – wird geprüft',
  scheduled: 'Termin steht',
  in_progress: 'Wird behoben',
  waiting: 'Wartet auf Material/Firma',
  resolved: 'Behoben',
  closed: 'Abgeschlossen',
  rejected: 'Nicht zuständig',
};
export const OPEN_STATUSES: readonly TicketStatus[] = ['new', 'acknowledged', 'scheduled', 'in_progress', 'waiting'];
export const isOpen = (s: TicketStatus) => OPEN_STATUSES.includes(s);

export const PRIORITIES = ['low', 'normal', 'high', 'emergency'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABEL: Record<Priority, string> = {
  low: 'Niedrig',
  normal: 'Normal',
  high: 'Hoch',
  emergency: 'Notfall',
};

/** Gewerke – Grundlage für Bündelung („Synergien“) und spätere Handwerker-Zuordnung. */
export const CATEGORIES = [
  'plumbing',
  'heating',
  'electrical',
  'windows_doors',
  'moisture',
  'roof_facade',
  'elevator',
  'outdoor',
  'pests',
  'locks_keys',
  'appliances',
  'cleaning',
  'noise_neighbors',
  'other',
] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> = {
  plumbing: 'Sanitär & Wasser',
  heating: 'Heizung & Warmwasser',
  electrical: 'Elektrik & Licht',
  windows_doors: 'Fenster & Türen',
  moisture: 'Feuchtigkeit & Schimmel',
  roof_facade: 'Dach & Fassade',
  elevator: 'Aufzug',
  outdoor: 'Hof, Garten & Außenanlage',
  pests: 'Schädlinge',
  locks_keys: 'Schlösser & Schlüssel',
  appliances: 'Geräte (Küche, Waschküche)',
  cleaning: 'Reinigung & Müll',
  noise_neighbors: 'Lärm & Hausordnung',
  other: 'Sonstiges',
};
export const CATEGORY_ICON: Record<Category, string> = {
  plumbing: '🚿',
  heating: '🔥',
  electrical: '💡',
  windows_doors: '🚪',
  moisture: '💧',
  roof_facade: '🏠',
  elevator: '🛗',
  outdoor: '🌳',
  pests: '🐜',
  locks_keys: '🔑',
  appliances: '🧺',
  cleaning: '🧹',
  noise_neighbors: '🔊',
  other: '📝',
};

/** Wo ist der Schaden? In der eigenen Wohnung oder in einem Gemeinschaftsbereich. */
export const COMMON_AREAS = [
  'stairwell',
  'entrance',
  'basement',
  'attic',
  'courtyard',
  'garden',
  'parking',
  'laundry',
  'bike_storage',
  'waste',
  'elevator',
  'roof',
  'facade',
  'other_common',
] as const;
export type CommonArea = (typeof COMMON_AREAS)[number];
export const COMMON_AREA_LABEL: Record<CommonArea, string> = {
  stairwell: 'Treppenhaus / Flur',
  entrance: 'Hauseingang / Briefkästen',
  basement: 'Keller',
  attic: 'Dachboden',
  courtyard: 'Hof',
  garden: 'Garten / Grünfläche',
  parking: 'Parkplatz / Tiefgarage',
  laundry: 'Waschküche',
  bike_storage: 'Fahrradraum',
  waste: 'Müllplatz',
  elevator: 'Aufzug',
  roof: 'Dach',
  facade: 'Fassade',
  other_common: 'Sonstiger Gemeinschaftsbereich',
};

/**
 * Sichtbarkeit von Kommentaren:
 *  internal – nur Verwaltung/Hausmeister
 *  reporter – Verwaltung + meldender Mieter (Standard bei privaten Tickets)
 *  public   – alle Mieter des Hauses (nur bei öffentlichen Tickets möglich)
 */
export const COMMENT_VISIBILITY = ['internal', 'reporter', 'public'] as const;
export type CommentVisibility = (typeof COMMENT_VISIBILITY)[number];
export const COMMENT_VISIBILITY_LABEL: Record<CommentVisibility, string> = {
  internal: 'Intern (nur Verwaltung)',
  reporter: 'An Meldenden',
  public: 'Öffentlich (alle Mieter im Haus)',
};

// ------------------------------------------------------------------ Pinnwand
/**
 * info        – allgemeine Info (z. B. Wasserabschaltung)
 * bundle      – Sammeltermin: Firma kommt, Mieter können passende Schäden dazumelden
 * event       – Termin/Veranstaltung (Eigentümerversammlung, Hoffest)
 * warning     – dringender Hinweis
 */
export const POST_KINDS = ['info', 'bundle', 'event', 'warning'] as const;
export type PostKind = (typeof POST_KINDS)[number];
export const POST_KIND_LABEL: Record<PostKind, string> = {
  info: 'Information',
  bundle: 'Sammeltermin',
  event: 'Termin',
  warning: 'Wichtiger Hinweis',
};

// ------------------------------------------------------------------ Hilfen
/** Sofort-Hinweise bei Notfällen, bevor der Mieter überhaupt ein Ticket abschickt. */
export const EMERGENCY_HINTS: Partial<Record<Category, string[]>> = {
  plumbing: [
    'Wasser tritt aus? Absperrhahn der Wohnung (meist Bad/Küche, unter der Spüle oder am Wasserzähler) zudrehen.',
    'Strom in betroffenen Räumen abschalten, wenn Wasser in die Nähe von Steckdosen kommt.',
    'Nachbarn unter Ihnen informieren.',
  ],
  electrical: [
    'Bei Brandgeruch oder Funken: Sicherung ausschalten und nichts mehr berühren.',
    'Bei Gefahr: Feuerwehr 112.',
  ],
  heating: ['Gasgeruch? Keine Schalter betätigen, Fenster öffnen, Haus verlassen, 112 bzw. Gas-Notdienst anrufen.'],
};

// ------------------------------------------------------------------ Termine
/** Wie jemand über Termine informiert werden möchte */
export const APPT_CHANNELS = ['email', 'sms', 'none'] as const;
export type ApptChannel = (typeof APPT_CHANNELS)[number];
export const APPT_CHANNEL_LABEL: Record<ApptChannel, string> = { email: 'E-Mail', sms: 'SMS', none: 'Nur im Portal' };
export type ApptResponse = 'pending' | 'accepted' | 'declined';
export const APPT_RESPONSE_LABEL: Record<ApptResponse, string> = { pending: 'Offen', accepted: 'Passt', declined: 'Passt nicht' };
export type ApptStatus = 'planned' | 'cancelled';
