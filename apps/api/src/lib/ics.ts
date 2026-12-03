/**
 * iCalendar (RFC 5545) für „In meinen Kalender übernehmen“.
 * METHOD:PUBLISH – der Kalender legt den Termin an, ohne eine Antwort an uns zu schicken.
 * Gleiche UID + höhere SEQUENCE → iPhone, Outlook und Google aktualisieren den vorhandenen Eintrag.
 */
export interface IcsEvent {
  id: string;
  sequence: number;
  status: 'planned' | 'cancelled';
  title: string;
  startsAt: string | Date;
  endsAt: string | Date;
  location?: string | null;
  description?: string | null;
  url?: string | null;
  updatedAt?: string | Date | null;
  /** Erinnerung im Kalender des Geräts, Minuten vorher (0 = keine) */
  alarmMinutes?: number;
}

const utc = (d: string | Date) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** TEXT-Werte escapen (Backslash, Semikolon, Komma, Zeilenumbruch) */
export const icsEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Zeilen nach 75 Oktetten falten (UTF-8-sicher, keine Zeichen zerschneiden) */
export function icsFold(line: string): string {
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    const limit = out.length === 0 ? 75 : 74; // Folgezeilen beginnen mit einem Leerzeichen
    if (bytes + b > limit) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}

export function buildIcs(events: IcsEvent[], opts: { calName?: string } = {}): string {
  const now = utc(new Date());
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Hauslotse//Termine//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  if (opts.calName) lines.push(`X-WR-CALNAME:${icsEscape(opts.calName)}`);
  for (const e of events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.id}@hauslotse`,
      `DTSTAMP:${e.updatedAt ? utc(e.updatedAt) : now}`,
      `DTSTART:${utc(e.startsAt)}`,
      `DTEND:${utc(e.endsAt)}`,
      `SEQUENCE:${e.sequence}`,
      `STATUS:${e.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`,
      `SUMMARY:${icsEscape((e.status === 'cancelled' ? 'ABGESAGT: ' : '') + e.title)}`,
      'TRANSP:OPAQUE',
    );
    if (e.location) lines.push(`LOCATION:${icsEscape(e.location)}`);
    if (e.description) lines.push(`DESCRIPTION:${icsEscape(e.description)}`);
    if (e.url) lines.push(`URL:${e.url}`);
    if (e.alarmMinutes && e.status !== 'cancelled') {
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(e.title)}`, `TRIGGER:-PT${e.alarmMinutes}M`, 'END:VALARM');
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

/** Dateiname ohne Sonderzeichen */
export const icsFilename = (title: string, startsAt: string | Date) =>
  `termin-${new Date(startsAt).toISOString().slice(0, 10)}-${title.toLowerCase().replace(/[äöüß]/g, (c) => ({ ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' })[c]!).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'hauslotse'}.ics`;
