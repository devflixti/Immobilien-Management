/**
 * Demo-Daten für Vorführung & Entwicklung.
 *   pnpm db:seed            – nur in eine leere Datenbank
 *   pnpm db:seed --reset    – vorhandene Daten LÖSCHEN und neu anlegen (nie in Produktion!)
 *
 * Läuft mit der Eigentümer-Verbindung (umgeht RLS bewusst) und erzeugt:
 *   - Verwaltung „Hausverwaltung Nordlicht (Demo)“ mit Admin, Verwalterin, Hausmeister
 *   - 4 Häuser, eines davon mit echter OSM-Umgebung (digitaler Zwilling „Haus Hauptstraße“)
 *   - Wohnungen, Mieter:innen, Tickets in allen Zuständen, Fotos, Kommentare, Pinnwand, Sammeltermin
 */
import { readFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import postgres from 'postgres';
import sharp from 'sharp';
import { config } from './config.js';
import { hashInviteCode, hashPassword, inviteCode } from './lib/crypto.js';
import { processImage } from './services/images.js';
import { localStorage } from './services/storage.js';
import { generateUnits } from './routes/buildings.js';

export const DEMO_PASSWORD = 'Demo-Passwort-2026';
const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '..', '..', '..', 'packages', 'twin', 'src', 'fixtures', 'umgebung-hauptstrasse.json');

type Ring = number[][];
function pointInRing(x: number, y: number, ring: Ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!;
    if (yi! > y !== yj! > y && x < ((xj! - xi!) * (y - yi!)) / (yj! - yi!) + xi!) inside = !inside;
  }
  return inside;
}

/** Ein schlichtes „Schadensfoto“ als Illustration (keine echten Fotos im Repo) */
async function demoPhoto(kind: 'stain' | 'pipe' | 'lamp' | 'tile' | 'radiator', seed: number) {
  const bg = { stain: '#e9e4da', pipe: '#d9dde0', lamp: '#2f3136', tile: '#f1f3f4', radiator: '#ece8e1' }[kind];
  const shapes: Record<typeof kind, string> = {
    stain: `<ellipse cx="${380 + seed * 20}" cy="260" rx="190" ry="120" fill="#b89a6a" opacity=".55"/><ellipse cx="${400 + seed * 15}" cy="250" rx="120" ry="80" fill="#8d6e43" opacity=".5"/><ellipse cx="420" cy="240" rx="50" ry="34" fill="#6e5330" opacity=".45"/>`,
    pipe: `<rect x="0" y="230" width="800" height="70" fill="#9aa3aa"/><rect x="380" y="215" width="60" height="100" rx="8" fill="#7b858c"/><path d="M410 320 q 6 40 0 80" stroke="#4a90c2" stroke-width="10" fill="none"/><circle cx="410" cy="420" r="12" fill="#4a90c2"/><ellipse cx="410" cy="540" rx="120" ry="18" fill="#4a90c2" opacity=".4"/>`,
    lamp: `<circle cx="400" cy="200" r="90" fill="#55585e"/><circle cx="400" cy="200" r="60" fill="#3b3d42"/><rect x="394" y="0" width="12" height="110" fill="#444"/><path d="M360 300 l20 30 l-15 10 l25 40" stroke="#888" stroke-width="3" fill="none"/>`,
    tile: Array.from({ length: 6 }, (_, r) => Array.from({ length: 8 }, (_, c) => `<rect x="${c * 100 + 3}" y="${r * 100 + 3}" width="94" height="94" fill="#fff" stroke="#cfd5d8"/>`).join('')).join('') + `<path d="M240 120 l60 80 l-30 60 l90 120 l-20 90" stroke="#5b5f63" stroke-width="4" fill="none"/>`,
    radiator: Array.from({ length: 9 }, (_, i) => `<rect x="${150 + i * 56}" y="160" width="44" height="300" rx="16" fill="#f7f5f0" stroke="#c9c3b6" stroke-width="3"/>`).join('') + `<circle cx="680" cy="300" r="26" fill="#d6d0c4"/><text x="680" y="310" font-size="26" text-anchor="middle" fill="#6b6457" font-family="sans-serif">0</text>`,
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="${bg}"/>${shapes[kind]}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 82 }).toBuffer();
}

/** Werktag in n Tagen (Wochenende → Montag) zur vollen Stunde */
function workday(days: number, hour: number) {
  const d = new Date(Date.now() + days * 86400_000);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  d.setHours(hour, 0, 0, 0);
  return d;
}

/** Termin um 10:00 Uhr in n Tagen */
function atTen(days: number) {
  const d = new Date(Date.now() + days * 86400_000);
  d.setHours(10, 0, 0, 0);
  return d;
}

export async function seed({ reset = false, log = console.log } = {}) {
  const sql = postgres(config.DATABASE_OWNER_URL, { max: 1, onnotice: () => {} });
  const storage = localStorage();
  try {
    const [{ n }] = (await sql`select count(*)::int as n from organizations`) as unknown as [{ n: number }];
    if (n > 0 && !reset) {
      log('Datenbank enthält bereits Daten – nichts geändert. Mit --reset alles löschen und neu anlegen.');
      return;
    }
    if (reset) {
      if (config.NODE_ENV === 'production') throw new Error('--reset ist in Produktion gesperrt');
      await sql`truncate organizations, users cascade`;
      log('Alle Daten gelöscht.');
    }
    const pw = await hashPassword(DEMO_PASSWORD);
    const demoCode = inviteCode();
    const ctxRaw = JSON.parse(await readFile(fixture, 'utf8'));
    const center = ctxRaw.center as { lat: number; lon: number };
    const target = (ctxRaw.buildings as Array<{ id: string; polygon: Ring }>).find((b) => pointInRing(center.lon, center.lat, b.polygon))?.id
      ?? 'osm-329902229';
    ctxRaw.target = target;

    await sql.begin(async (tx) => {
      const [org] = await tx`insert into organizations (name, emergency_phone) values ('Hausverwaltung Nordlicht (Demo)', '040 123 456 78') returning id`;
      const orgId = org!.id as string;
      const user = async (email: string, name: string, role: string, phone: string | null = null) => {
        const [u] = await tx`insert into users (email, name, phone, password_hash) values (${email}, ${name}, ${phone}, ${pw}) returning id`;
        await tx`insert into memberships (org_id, user_id, role) values (${orgId}, ${u!.id}, ${role})`;
        return u!.id as string;
      };
      const admin = await user('admin@demo.hauslotse.de', 'Anna Admin', 'admin');
      // Demo-Admin ist zugleich Betreiber:in der Plattform (sieht die Betreiber-Konsole)
      await tx`insert into platform_operators (user_id) values (${admin}) on conflict do nothing`;
      const manager = await user('verwaltung@demo.hauslotse.de', 'Vera Verwalterin', 'manager', '040 555 0101');
      const caretaker = await user('hausmeister@demo.hauslotse.de', 'Hannes Hausmeister', 'caretaker', '0170 555 0102');

      // ---------------------------------------------------------- Häuser
      const mkBuilding = async (name: string, street: string, nr: string, plz: string, city: string, lat: number, lon: number, floors: number, perFloor: number, yearBuilt: number) => {
        const [b] = await tx`insert into buildings (org_id, name, street, house_number, postal_code, city, lat, lon, floors_above_ground, year_built)
          values (${orgId}, ${name}, ${street}, ${nr}, ${plz}, ${city}, ${lat}, ${lon}, ${floors}, ${yearBuilt}) returning id`;
        const units: Record<string, string> = {};
        for (const u of generateUnits(floors, perFloor)) {
          const [r] = await tx`insert into units (org_id, building_id, label, floor, position, area_sqm, rooms)
            values (${orgId}, ${b!.id}, ${u.label}, ${u.floor}, ${u.position}, ${55 + ((u.floor * 7 + u.label.length * 3) % 30)}, ${2 + (u.floor % 2)}) returning id`;
          units[u.label] = r!.id;
        }
        return { id: b!.id as string, units };
      };
      const haupt = await mkBuilding('Haus Hauptstraße', 'Hauptstraße', '6', '21465', 'Wentorf bei Hamburg', center.lat, center.lon, 3, 2, 1962);
      await tx`insert into building_context (building_id, org_id, data) values (${haupt.id}, ${orgId}, ${tx.json(ctxRaw)})`;
      const linden = await mkBuilding('Lindenhof', 'Lindenallee', '3', '21465', 'Wentorf bei Hamburg', 53.4952, 10.2594, 4, 2, 1974);
      const muehle = await mkBuilding('Am Mühlenteich 12', 'Am Mühlenteich', '12', '21465', 'Wentorf bei Hamburg', 53.4889, 10.2461, 3, 3, 1991);
      const altona = await mkBuilding('Elbblick Altona', 'Elbchaussee', '140', '22763', 'Hamburg', 53.5462, 9.9195, 5, 2, 1908);

      // ---------------------------------------------------------- Mieter:innen
      const tenant = async (email: string, name: string, unitId: string, monthsAgo: number, phone: string | null = null) => {
        const id = await user(email, name, 'tenant', phone);
        await tx`insert into tenancies (org_id, unit_id, user_id, start_date) values (${orgId}, ${unitId}, ${id}, current_date - make_interval(months => ${monthsAgo}))`;
        return id;
      };
      const mia = await tenant('mieterin@demo.hauslotse.de', 'Mia Mieterin', haupt.units['WE 04']!, 26, '0151 555 0110');
      const ben = await tenant('ben.k@demo.hauslotse.de', 'Ben Kaya', haupt.units['WE 01']!, 60);
      const clara = await tenant('clara.s@demo.hauslotse.de', 'Clara Schulz', haupt.units['WE 05']!, 8);
      const deniz = await tenant('deniz.a@demo.hauslotse.de', 'Deniz Arslan', linden.units['WE 03']!, 30);
      const emil = await tenant('emil.w@demo.hauslotse.de', 'Emil Wagner', linden.units['WE 07']!, 14);
      const fatma = await tenant('fatma.y@demo.hauslotse.de', 'Fatma Yilmaz', muehle.units['WE 05']!, 40);
      const gero = await tenant('gero.h@demo.hauslotse.de', 'Gero Hansen', altona.units['WE 02']!, 90);
      // Offene Einladungen (im Betrieb liegt nur der Hash vor). Eine davon mit bekanntem Code zum Ausprobieren.
      for (const [b, l] of [[haupt, 'WE 06'], [linden, 'WE 01']] as const) {
        await tx`insert into invites (org_id, unit_id, code_hash, name_hint, expires_at, created_by)
          values (${orgId}, ${b.units[l]!}, ${randomBytes(32)}, null, now() + interval '20 days', ${manager})`;
      }
      await tx`insert into invites (org_id, unit_id, code_hash, name_hint, expires_at, created_by)
        values (${orgId}, ${haupt.units['WE 02']!}, ${hashInviteCode(demoCode)}, 'Familie Neumann', now() + interval '30 days', ${manager})`;

      // ---------------------------------------------------------- Pinnwand
      const [bundle] = await tx`insert into board_posts (org_id, kind, title, body, category, contractor, event_date, respond_until, pinned, created_by)
        values (${orgId}, 'bundle', 'Sanitär-Sammeltermin: Firma Wasserwerk Nord kommt ins Haus',
          ${'Am angegebenen Tag ist die Firma Wasserwerk Nord ohnehin bei uns im Einsatz. Tropft bei Ihnen ein Hahn, läuft die Spülung nach oder ist eine Silikonfuge schimmelig? Melden Sie es bis zum Stichtag hier – dann wird es im selben Termin miterledigt. Das spart Anfahrt und Kosten für alle.'},
          'plumbing', 'Wasserwerk Nord GmbH', current_date + 18, current_date + 11, true, ${manager}) returning id`;
      for (const b of [haupt, linden]) await tx`insert into board_post_buildings (post_id, building_id, org_id) values (${bundle!.id}, ${b.id}, ${orgId})`;
      const [info] = await tx`insert into board_posts (org_id, kind, title, body, event_date, created_by)
        values (${orgId}, 'event', 'Treppenhausreinigung: neuer Dienstleister ab nächstem Monat',
          'Ab dem 1. übernimmt die Firma Glanzwerk die Reinigung. Die Treppenhäuser werden dann wöchentlich dienstags gereinigt. Bitte halten Sie die Flure frei von Schuhen und Kinderwagen.',
          current_date + 26, ${manager}) returning id`;
      for (const b of [haupt, linden, muehle]) await tx`insert into board_post_buildings (post_id, building_id, org_id) values (${info!.id}, ${b.id}, ${orgId})`;
      const [warn] = await tx`insert into board_posts (org_id, kind, title, body, event_date, created_by)
        values (${orgId}, 'warning', 'Wasser abgestellt: Mittwoch 9–12 Uhr',
          'Wegen des Austauschs eines Absperrventils im Keller ist das Wasser im ganzen Haus am Mittwoch von 9 bis 12 Uhr abgestellt. Bitte vorher etwas Wasser bereitstellen.',
          current_date + 5, ${caretaker}) returning id`;
      await tx`insert into board_post_buildings (post_id, building_id, org_id) values (${warn!.id}, ${altona.id}, ${orgId})`;

      // ---------------------------------------------------------- Tickets
      let no = 1000;
      type T = {
        b: { id: string; units: Record<string, string> }; unit?: string; area?: string; room?: string; by: string; staff?: boolean;
        cat: string; title: string; desc: string; status?: string; prio?: string; daysAgo: number;
        pub?: [string, string]; assignee?: string; contractor?: string; scheduledIn?: number; photos?: Array<Parameters<typeof demoPhoto>[0]>;
        comments?: Array<[string, string, 'internal' | 'reporter' | 'public', boolean]>; affected?: string[]; bundle?: boolean; access?: boolean; availability?: string;
      };
      const tickets: T[] = [
        { b: haupt, unit: 'WE 04', room: 'Bad', by: mia, cat: 'plumbing', title: 'Wasserhahn im Bad tropft', desc: 'Der Wasserhahn am Waschbecken tropft seit einer Woche, auch wenn er ganz zugedreht ist.', status: 'acknowledged', daysAgo: 6, photos: ['pipe'], bundle: true, access: true, availability: 'werktags ab 15 Uhr',
          comments: [['Danke für die Meldung! Wir nehmen das beim Sanitär-Sammeltermin mit – Sie müssen nichts weiter tun.', manager, 'reporter', true]] },
        { b: haupt, area: 'stairwell', by: ben, cat: 'electrical', title: 'Licht im Treppenhaus 2. OG defekt', desc: 'Die Lampe im 2. OG geht nicht mehr an, abends ist es stockdunkel.', status: 'scheduled', daysAgo: 3, assignee: caretaker, scheduledIn: 1,
          pub: ['Treppenhausbeleuchtung 2. OG', 'Die Beleuchtung im 2. OG ist defekt. Unser Hausmeister tauscht sie morgen aus.'], photos: ['lamp'], affected: [mia, clara],
          comments: [['Leuchtmittel + Bewegungsmelder bestellt', caretaker, 'internal', true], ['Der Hausmeister kommt morgen Vormittag.', manager, 'public', true]] },
        { b: haupt, unit: 'WE 05', room: 'Schlafzimmer', by: clara, cat: 'moisture', title: 'Schimmelfleck an der Außenwand', desc: 'In der Ecke hinter dem Schrank hat sich ein dunkler Fleck gebildet, ca. 30×20 cm.', status: 'new', prio: 'high', daysAgo: 1, photos: ['stain'], access: true, availability: 'Mo/Mi ganztags' },
        { b: haupt, area: 'courtyard', by: ben, cat: 'outdoor', title: 'Hoftor schließt nicht mehr', desc: 'Das Tor zum Hof fällt nicht mehr ins Schloss.', status: 'resolved', daysAgo: 21, assignee: caretaker,
          comments: [['Schließblech nachgestellt – schließt wieder.', caretaker, 'reporter', true]] },
        { b: linden, unit: 'WE 03', room: 'Bad', by: deniz, cat: 'plumbing', title: 'WC-Spülung läuft ständig nach', desc: 'Die Spülung hört nicht auf zu laufen, man hört es die ganze Nacht.', status: 'new', daysAgo: 4, bundle: true },
        { b: linden, unit: 'WE 07', room: 'Küche', by: emil, cat: 'plumbing', title: 'Abfluss Spüle sehr langsam', desc: 'Das Wasser läuft kaum ab, Rohrreiniger hat nicht geholfen.', status: 'acknowledged', daysAgo: 9 },
        { b: linden, unit: 'WE 03', room: 'Wohnzimmer', by: deniz, cat: 'heating', title: 'Heizung bleibt kalt', desc: 'Der Heizkörper im Wohnzimmer wird nicht mehr warm, entlüften hat nichts gebracht.', status: 'in_progress', prio: 'high', daysAgo: 2, assignee: caretaker, contractor: 'Wärme & Co. KG', photos: ['radiator'] },
        { b: muehle, unit: 'WE 05', room: 'Bad', by: fatma, cat: 'plumbing', title: 'Fliese in der Dusche gesprungen', desc: 'Eine Wandfliese hat einen Riss, dahinter könnte Wasser eindringen.', status: 'new', daysAgo: 12, photos: ['tile'] },
        { b: muehle, area: 'basement', by: caretaker, staff: true, cat: 'electrical', title: 'Kellerflur: Notbeleuchtung prüfen', desc: 'Bei der Begehung aufgefallen: Notleuchte blinkt.', status: 'waiting', daysAgo: 15, assignee: caretaker, contractor: 'Elektro Petersen' },
        { b: altona, unit: 'WE 02', room: 'Küche', by: gero, cat: 'heating', title: 'Kein Warmwasser!', desc: 'Seit heute früh kommt nur kaltes Wasser, auch in der Dusche.', status: 'new', prio: 'emergency', daysAgo: 0 },
        { b: altona, area: 'entrance', by: gero, cat: 'locks_keys', title: 'Briefkastenschloss klemmt', desc: 'Mein Briefkasten (Nr. 2) lässt sich nur mit Gewalt öffnen.', status: 'closed', daysAgo: 40 },
      ];
      const ticketIds: string[] = [];
      for (const t of tickets) {
        no++;
        const created = new Date(Date.now() - t.daysAgo * 86400_000 - (no % 7) * 3600_000);
        const status = t.status ?? 'new';
        const firstResp = status === 'new' ? null : new Date(created.getTime() + (2 + (no % 5) * 3) * 3600_000);
        const resolved = ['resolved', 'closed'].includes(status) ? new Date(created.getTime() + 3 * 86400_000) : null;
        const [r] = await tx`insert into tickets (org_id, number, building_id, unit_id, common_area, room, category, title, description, status, priority,
            is_public, public_title, public_description, created_by, reporter_is_staff, assignee_id, contractor, scheduled_at, access_permission, availability,
            board_post_id, first_response_at, resolved_at, created_at, updated_at)
          values (${orgId}, ${no}, ${t.b.id}, ${t.unit ? t.b.units[t.unit]! : null}, ${t.area ?? null}, ${t.room ?? null}, ${t.cat}, ${t.title}, ${t.desc},
            ${status}, ${t.prio ?? 'normal'}, ${!!t.pub}, ${t.pub?.[0] ?? null}, ${t.pub?.[1] ?? null}, ${t.by}, ${!!t.staff}, ${t.assignee ?? null},
            ${t.contractor ?? null}, ${t.scheduledIn != null ? atTen(t.scheduledIn) : null},
            ${!!t.access}, ${t.availability ?? null}, ${t.bundle ? bundle!.id : null}, ${firstResp}, ${resolved}, ${created}, ${resolved ?? firstResp ?? created})
          returning id`;
        const id = r!.id as string;
        ticketIds.push(id);
        await tx`insert into ticket_events (org_id, ticket_id, actor_id, actor_is_staff, type, data, created_at)
          values (${orgId}, ${id}, ${t.by}, ${!!t.staff}, 'created', ${tx.json({ priority: t.prio ?? 'normal' })}, ${created})`;
        if (status !== 'new') {
          await tx`insert into ticket_events (org_id, ticket_id, actor_id, actor_is_staff, type, data, created_at)
            values (${orgId}, ${id}, ${manager}, true, 'status_changed', ${tx.json({ from: 'new', to: status })}, ${firstResp})`;
        }
        if (t.pub) await tx`insert into ticket_events (org_id, ticket_id, actor_id, actor_is_staff, type, created_at) values (${orgId}, ${id}, ${manager}, true, 'published', ${firstResp})`;
        for (const [i, [body, author, vis, staff]] of (t.comments ?? []).entries()) {
          const name = author === manager ? 'Vera Verwalterin' : author === caretaker ? 'Hannes Hausmeister' : 'Mieter:in';
          await tx`insert into ticket_comments (org_id, ticket_id, author_id, author_is_staff, author_display, visibility, body, created_at)
            values (${orgId}, ${id}, ${author}, ${staff}, ${name}, ${vis}, ${body}, ${new Date(created.getTime() + (i + 1) * 5 * 3600_000)})`;
        }
        for (const u of t.affected ?? []) await tx`insert into ticket_affected (ticket_id, user_id, org_id) values (${id}, ${u}, ${orgId})`;
        for (const [i, kind] of (t.photos ?? []).entries()) {
          const img = await processImage(await demoPhoto(kind, i));
          const attId = randomUUID();
          const base = `org/${orgId}/tickets/${id}/${attId}`;
          await storage.put(`${base}.webp`, img.full);
          await storage.put(`${base}-thumb.webp`, img.thumb);
          await tx`insert into ticket_attachments (id, org_id, ticket_id, uploaded_by, storage_key, thumb_key, mime_type, size_bytes, width, height, is_public, created_at)
            values (${attId}, ${orgId}, ${id}, ${t.by}, ${base + '.webp'}, ${base + '-thumb.webp'}, 'image/webp', ${img.full.length}, ${img.width}, ${img.height}, ${!!t.pub}, ${created})`;
        }
      }
      await tx`update organizations set ticket_seq = ${no} where id = ${orgId}`;

      // Ein paar Benachrichtigungen, damit die Glocke etwas zeigt
      for (const uid of [admin, manager]) {
        await tx`insert into notifications (org_id, user_id, kind, title, body, link)
          values (${orgId}, ${uid}, 'ticket_new', '🚨 Notfall: Kein Warmwasser!', 'Elbblick Altona · WE 02', ${'/tickets/' + ticketIds[9]})`;
        await tx`insert into notifications (org_id, user_id, kind, title, body, link)
          values (${orgId}, ${uid}, 'ticket_new', 'Neue Meldung: Schimmelfleck an der Außenwand', 'Haus Hauptstraße · WE 05', ${'/tickets/' + ticketIds[2]})`;
      }
      await tx`insert into notifications (org_id, user_id, kind, title, body, link)
        values (${orgId}, ${mia}, 'comment', 'Antwort der Hausverwaltung', 'Wasserhahn im Bad tropft', ${'/tickets/' + ticketIds[0]})`;

      // ---------------------------------------------------------- Termine (Kalender + Mieter-Termine)
      type A = { ticket?: number; b: { id: string }; title: string; contractor?: string; note?: string; d: number; from: number; to: number; ask: boolean; by: string;
        who: Array<[string, string, 'pending' | 'accepted' | 'declined', string?]> };
      const appts: A[] = [
        { ticket: 0, b: haupt, title: 'Sanitär: Wasserhahn reparieren', contractor: 'Sanitär Brandt', note: 'Bitte den Bereich unter dem Waschbecken freiräumen.', d: 2, from: 9, to: 12, ask: true, by: manager,
          who: [[mia, haupt.units['WE 04']!, 'pending']] },
        { ticket: 2, b: haupt, title: 'Feuchtigkeit begutachten', contractor: 'Feuchte & Bau Gutachten', d: 3, from: 13, to: 15, ask: true, by: manager,
          who: [[clara, haupt.units['WE 05']!, 'declined', 'Nur vormittags möglich, ab Donnerstag ganztags']] },
        { ticket: 6, b: linden, title: 'Heizung prüfen', contractor: 'Wärme & Co. KG', d: 1, from: 8, to: 10, ask: true, by: caretaker,
          who: [[deniz, linden.units['WE 03']!, 'accepted']] },
        { ticket: 1, b: haupt, title: 'Treppenhauslicht 2. OG tauschen', contractor: 'Hannes Hausmeister', d: 1, from: 10, to: 11, ask: false, by: caretaker, who: [] },
        { ticket: 8, b: muehle, title: 'Notbeleuchtung Keller prüfen', contractor: 'Elektro Petersen', note: 'Der Keller wird für ca. 1 Stunde ohne Licht sein.', d: 4, from: 14, to: 15, ask: false, by: caretaker,
          who: [[fatma, muehle.units['WE 05']!, 'pending']] },
        { b: linden, title: 'Rauchmelder-Wartung', contractor: 'Brandschutz Nord', note: 'Alle Wohnungen – bitte Zugang ermöglichen oder Schlüssel beim Hausmeister hinterlegen.', d: 6, from: 8, to: 12, ask: true, by: manager,
          who: [[deniz, linden.units['WE 03']!, 'accepted'], [emil, linden.units['WE 07']!, 'pending']] },
      ];
      for (const a of appts) {
        const [r] = await tx`insert into appointments (org_id, building_id, ticket_id, title, contractor, note, starts_at, ends_at, needs_confirmation, created_by)
          values (${orgId}, ${a.b.id}, ${a.ticket === undefined ? null : ticketIds[a.ticket]!}, ${a.title}, ${a.contractor ?? null}, ${a.note ?? null},
                  ${workday(a.d, a.from)}, ${workday(a.d, a.to)}, ${a.ask}, ${a.by}) returning id`;
        for (const [uid, unit, resp, note] of a.who) {
          await tx`insert into appointment_participants (appointment_id, org_id, user_id, unit_id, response, response_note, responded_at, response_via, notified_at)
            values (${r!.id}, ${orgId}, ${uid}, ${unit}, ${resp}, ${note ?? null}, ${resp === 'pending' ? null : new Date(Date.now() - 5 * 3600_000)},
                    ${resp === 'pending' ? null : 'link'}, ${new Date(Date.now() - 20 * 3600_000)})`;
        }
      }
      await tx`insert into notifications (org_id, user_id, kind, title, body, link)
        values (${orgId}, ${mia}, 'appt.request', 'Terminanfrage: Sanitär: Wasserhahn reparieren', 'Passt Ihnen der Termin?', '/termine')`;

      // ---------------------------------------------------------- Zweite Verwaltung (Testphase) – zeigt die Trennung
      const [o2] = await tx`insert into organizations (name, status, trial_ends_at, contact_email)
        values ('Elbblick Immobilien GmbH (Demo)', 'trial', current_date + 21, 'chef@elbblick.demo.hauslotse.de') returning id`;
      const [u2] = await tx`insert into users (email, name, password_hash) values ('chef@elbblick.demo.hauslotse.de', 'Eike Elbblick', ${pw}) returning id`;
      await tx`insert into memberships (org_id, user_id, role) values (${o2!.id}, ${u2!.id}, 'admin')`;
      await tx`insert into buildings (org_id, name, street, house_number, postal_code, city, lat, lon, floors_above_ground)
        values (${o2!.id}, 'Elbchaussee 12', 'Elbchaussee', '12', '22765', 'Hamburg', 53.5468, 9.9300, 4)`;

      // Demo-Benachrichtigungen sollen keine echten E-Mails auslösen
      await tx`delete from email_outbox`;
    });

    log('\n✓ Demo-Daten angelegt. Anmeldung (Passwort überall: ' + DEMO_PASSWORD + '):');
    log('  Admin         admin@demo.hauslotse.de      (zugleich Betreiber:in → /platform)');
    log('  2. Verwaltung chef@elbblick.demo.hauslotse.de (Testphase, sieht nichts von Nordlicht)');
    log('  Verwaltung    verwaltung@demo.hauslotse.de');
    log('  Hausmeister   hausmeister@demo.hauslotse.de');
    log('  Mieterin      mieterin@demo.hauslotse.de   (Haus Hauptstraße, WE 04)');
    log(`  Einladungscode zum Ausprobieren (Haus Hauptstraße, WE 02): ${demoCode}  →  ${config.PUBLIC_URL}/join/${demoCode}`);
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  seed({ reset: process.argv.includes('--reset') }).then(
    () => process.exit(0),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
