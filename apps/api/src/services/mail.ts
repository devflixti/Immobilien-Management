/**
 * E-Mail-Versand über einen Postausgang (Transactional Outbox):
 *  1. Fachlogik legt in DERSELBEN Transaktion einen Auftrag in email_outbox ab (enqueueMail).
 *     → Keine Mail ohne gespeicherte Aktion, keine Aktion ohne Mail (auch wenn SMTP kurz ausfällt).
 *  2. Der Worker holt Aufträge mit SKIP LOCKED (mehrere Instanzen möglich), rendert die Vorlage,
 *     versendet per SMTP und leert danach die Daten (keine Links/Tokens dauerhaft in der DB).
 *  3. Fehler → erneuter Versuch mit wachsendem Abstand (1, 2, 4 … Minuten), nach 8 Versuchen „failed“.
 */
import nodemailer, { type Transporter } from 'nodemailer';
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config.js';
import { withWorker, type Sql, type Tx } from '../db.js';
import { buildIcs, icsFilename } from '../lib/ics.js';
import { createSmsSender, type SmsSender } from './sms.js';

export type MailTemplate = 'notification' | 'staff_invite' | 'org_invite' | 'password_reset' | 'tenant_invite' | 'appointment';

export interface MailJob {
  orgId?: string | null;
  to: string;
  toName?: string | null;
  template: MailTemplate;
  data: Record<string, unknown>;
}

const DB_ROLES = new Set(['hl_anon', 'hl_tenant', 'hl_staff', 'hl_worker']);

/** Mail in der laufenden Transaktion einreihen (Rolle wird kurz auf hl_worker gewechselt). */
export async function enqueueMail(tx: Tx, job: MailJob) {
  const [row] = await tx`select current_user as r`;
  const prev = String(row!.r);
  if (!DB_ROLES.has(prev)) throw new Error(`enqueueMail: unerwartete Rolle ${prev}`);
  await tx.unsafe('set local role hl_worker');
  await tx`insert into email_outbox (org_id, to_email, to_name, template, data)
    values (${job.orgId ?? null}, ${job.to}, ${job.toName ?? null}, ${job.template}, ${tx.json(job.data as never)})`;
  await tx.unsafe(`set local role ${prev}`);
}

// ------------------------------------------------------------------------------------ Vorlagen

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const abs = (link: unknown) => {
  const l = String(link ?? '/');
  return /^https?:\/\//.test(l) ? l : `${config.PUBLIC_URL.replace(/\/$/, '')}${l.startsWith('/') ? '' : '/'}${l}`;
};
const dateDe = (iso: unknown) => (iso ? new Date(String(iso)).toLocaleDateString('de-DE', { day: '2-digit', month: 'long', year: 'numeric' }) : '');
const ROLE_DE: Record<string, string> = { admin: 'Administrator:in', manager: 'Verwalter:in', caretaker: 'Hausmeister:in' };

export interface Rendered { subject: string; text: string; html: string; attachments?: Array<{ filename: string; content: string; contentType: string }> }

/** Termin-Zeiten immer in deutscher Zeit, egal wo der Server läuft */
const TZ = 'Europe/Berlin';
export const apptDay = (iso: unknown) => new Date(String(iso)).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ });
const apptDayShort = (iso: unknown) => new Date(String(iso)).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: TZ });
const apptTime = (iso: unknown) => new Date(String(iso)).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
export const apptWhen = (d: { startsAt: unknown; endsAt: unknown }) => {
  const sameDay = apptDayShort(d.startsAt) === apptDayShort(d.endsAt);
  return sameDay
    ? `${apptDay(d.startsAt)}, ${apptTime(d.startsAt)}–${apptTime(d.endsAt)} Uhr`
    : `${apptDay(d.startsAt)}, ${apptTime(d.startsAt)} Uhr bis ${apptDay(d.endsAt)}, ${apptTime(d.endsAt)} Uhr`;
};
const berlinDate = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: TZ });
const relDay = (iso: unknown) => {
  const d = berlinDate(new Date(String(iso)));
  if (d === berlinDate(new Date())) return 'heute';
  if (d === berlinDate(new Date(Date.now() + 86400_000))) return 'morgen';
  return `am ${apptDayShort(iso)}`;
};

interface Cta { label: string; url: string; secondary?: boolean }

function layout(opts: { preheader: string; heading: string; paragraphs: string[]; cta?: Cta; ctas?: Cta[]; footer: string }): { text: string; html: string } {
  const ctas = opts.ctas ?? (opts.cta ? [opts.cta] : []);
  opts = { ...opts, cta: ctas[0] };
  const text = [opts.heading, '', ...opts.paragraphs, ...(ctas.length ? ['', ...ctas.map((c) => `${c.label}: ${c.url}`)] : []), '', '—', opts.footer].join('\n');
  const html = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(opts.heading)}</title></head>
<body style="margin:0;background:#efece6;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c1c1e">
<span style="display:none;max-height:0;overflow:hidden">${esc(opts.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fffdf9;border-radius:16px;padding:28px">
<tr><td style="font-weight:700;font-size:15px;color:#e4572e;padding-bottom:14px">🏠 Hauslotse</td></tr>
<tr><td style="font-size:22px;font-weight:700;line-height:1.25;padding-bottom:12px">${esc(opts.heading)}</td></tr>
${opts.paragraphs.map((p) => `<tr><td style="font-size:15px;line-height:1.55;padding-bottom:10px">${esc(p).replace(/\n/g, '<br>')}</td></tr>`).join('')}
${opts.cta ? `<tr><td style="padding:14px 0 18px">${ctas.map((c) => `<a href="${esc(c.url)}" style="${c.secondary ? 'background:#fff;color:#1c1c1e;border:1px solid #d6d0c4' : 'background:#e4572e;color:#fff;border:1px solid #e4572e'};text-decoration:none;font-weight:600;padding:12px 20px;border-radius:12px;display:inline-block;margin:0 8px 8px 0">${esc(c.label)}</a>`).join('')}</td></tr>
<tr><td style="font-size:12px;color:#77726a;word-break:break-all">Falls der Knopf nicht funktioniert: ${esc(opts.cta.url)}</td></tr>` : ''}
<tr><td style="border-top:1px solid #e6e1d8;margin-top:18px;padding-top:14px;font-size:12px;color:#77726a">${esc(opts.footer)}</td></tr>
</table></td></tr></table></body></html>`;
  return { text, html };
}

export function renderMail(template: string, d: Record<string, unknown>): Rendered {
  switch (template) {
    case 'notification': {
      const subject = `${d.title}`;
      return {
        subject: `[${d.orgName}] ${subject}`.slice(0, 200),
        ...layout({
          preheader: String(d.body ?? d.title),
          heading: String(d.title),
          paragraphs: d.body ? [String(d.body)] : [],
          cta: d.link ? { label: 'Im Portal ansehen', url: abs(d.link) } : undefined,
          footer: `Sie erhalten diese Nachricht vom Portal von ${d.orgName}. E-Mail-Benachrichtigungen können Sie im Portal unter „Profil“ abschalten.`,
        }),
      };
    }
    case 'staff_invite':
      return {
        subject: `Einladung ins Team von ${d.orgName}`,
        ...layout({
          preheader: `${d.inviterName} lädt Sie als ${ROLE_DE[String(d.role)] ?? d.role} ein.`,
          heading: `Willkommen im Team von ${d.orgName}`,
          paragraphs: [
            `${d.inviterName} hat Sie als ${ROLE_DE[String(d.role)] ?? d.role} zum Hauslotse-Portal von ${d.orgName} eingeladen.`,
            `Der Link ist bis ${dateDe(d.expiresAt)} gültig und kann nur einmal verwendet werden.`,
          ],
          cta: { label: 'Einladung annehmen', url: abs(d.link) },
          footer: 'Sie haben diese Einladung nicht erwartet? Dann ignorieren Sie diese E-Mail einfach.',
        }),
      };
    case 'org_invite':
      return {
        subject: `Ihr Zugang zu Hauslotse für ${d.orgName}`,
        ...layout({
          preheader: 'Richten Sie jetzt Ihr Verwaltungsportal ein.',
          heading: `Hallo${d.contactName ? ` ${d.contactName}` : ''}, Ihr Portal ist bereit`,
          paragraphs: [
            `Für ${d.orgName} wurde ein Hauslotse-Portal vorbereitet. Mit dem Link legen Sie Ihr Administrator-Konto an und können sofort Häuser importieren und Mieter:innen einladen.`,
            d.trialDays ? `Sie können Hauslotse ${d.trialDays} Tage lang unverbindlich testen.` : '',
            `Der Link ist bis ${dateDe(d.expiresAt)} gültig und nur einmal verwendbar.`,
          ].filter(Boolean),
          cta: { label: 'Portal einrichten', url: abs(d.link) },
          footer: 'Sie haben diese Einladung nicht erwartet? Dann ignorieren Sie diese E-Mail einfach.',
        }),
      };
    case 'password_reset':
      return {
        subject: 'Passwort zurücksetzen',
        ...layout({
          preheader: 'Link zum Festlegen eines neuen Passworts (1 Stunde gültig)',
          heading: 'Neues Passwort festlegen',
          paragraphs: [
            `Hallo ${d.name ?? ''},`.trim(),
            'für Ihr Hauslotse-Konto wurde ein neues Passwort angefordert. Der Link ist eine Stunde gültig. Danach werden alle bestehenden Anmeldungen beendet.',
          ],
          cta: { label: 'Passwort festlegen', url: abs(d.link) },
          footer: 'Sie haben das nicht angefordert? Dann ignorieren Sie diese E-Mail – Ihr Passwort bleibt unverändert.',
        }),
      };
    case 'tenant_invite':
      return {
        subject: `Ihr Zugang zum Mieterportal – ${d.buildingName}`,
        ...layout({
          preheader: 'Schäden per Handy melden, Infos zum Haus erhalten.',
          heading: 'Ihr Zugang zum Mieterportal',
          paragraphs: [
            `${d.nameHint ? `Guten Tag ${d.nameHint},` : 'Guten Tag,'}`,
            `ab sofort können Sie Schäden in Ihrer Wohnung (${d.unitLabel}) direkt mit dem Handy melden – mit Foto – und sehen, was im Haus passiert.`,
            `Ihr Code: ${d.code}\nGültig bis ${dateDe(d.expiresAt)}, nur einmal verwendbar.`,
          ],
          cta: { label: 'Zugang einrichten', url: abs(d.link) },
          footer: `${d.orgName} · Bei Notfällen (Wasser, Gas, Strom) bitte direkt anrufen.`,
        }),
      };
    case 'appointment':
      return renderAppointmentMail(d);
    default:
      throw new Error(`Unbekannte Mail-Vorlage: ${template}`);
  }
}

/** Die .ics-Datei eines Termins aus den Daten im Postausgang */
export function appointmentIcs(d: Record<string, unknown>): string {
  return buildIcs([{
    id: String(d.apptId),
    sequence: Number(d.sequence ?? 0),
    status: d.kind === 'cancelled' || d.status === 'cancelled' ? 'cancelled' : 'planned',
    title: `${d.title}${d.contractor ? ` (${d.contractor})` : ''}`,
    startsAt: String(d.startsAt),
    endsAt: String(d.endsAt),
    location: [d.address, d.unitLabel].filter(Boolean).join(' · '),
    description: [d.note ? `Hinweis: ${d.note}` : '', `Hausverwaltung: ${d.orgName}`, d.link ? `Zusagen/absagen: ${abs(d.link)}` : ''].filter(Boolean).join('\n'),
    alarmMinutes: d.kind === 'cancelled' ? 0 : 120,
  }]);
}

function renderAppointmentMail(d: Record<string, unknown>): Rendered {
  const kind = String(d.kind);
  const ask = !!d.needsConfirmation && kind !== 'cancelled';
  const answered = d.response === 'accepted' || d.response === 'declined';
  const when = apptWhen(d as { startsAt: unknown; endsAt: unknown });
  const where = [d.address, d.unitLabel ? `Wohnung ${d.unitLabel}` : ''].filter(Boolean).join(' · ');
  const facts = [`📅 ${when}`, `📍 ${where}`, d.contractor ? `🔧 ${d.contractor}` : ''].filter(Boolean).join('\n');
  const link = abs(d.link);
  const head: Record<string, [string, string]> = {
    request: [`Terminanfrage: ${d.title}`, 'Passt Ihnen dieser Termin?'],
    info: [`Termin: ${d.title}`, 'Ein Termin ist geplant'],
    changed: [`Termin geändert: ${d.title}`, 'Der Termin hat sich geändert'],
    cancelled: [`Termin abgesagt: ${d.title}`, 'Der Termin ist abgesagt'],
    reminder: [`Erinnerung: ${d.title} ${relDay(d.startsAt)}`, `Erinnerung: Termin ${relDay(d.startsAt)}`],
  };
  const [subject, heading] = head[kind] ?? head.info!;
  const paragraphs = [
    `Guten Tag ${d.name ?? ''},`.replace(' ,', ','),
    kind === 'cancelled'
      ? `der folgende Termin („${d.title}“) findet nicht statt. Wir melden uns mit einem neuen Termin.`
      : kind === 'changed'
        ? `der Termin „${d.title}“ wurde geändert. Es gilt jetzt:`
        : `für „${d.title}“ ist folgender Termin geplant:`,
    facts,
    d.note && kind !== 'cancelled' ? `Hinweis der Hausverwaltung: ${d.note}` : '',
    ask && kind !== 'reminder' ? 'Bitte geben Sie kurz Bescheid, ob der Termin passt – ein Klick genügt. Sie brauchen dafür kein Passwort.' : '',
    ask && kind === 'reminder' ? (answered && d.response === 'accepted' ? 'Danke für Ihre Zusage. Passt es doch nicht mehr? Dann sagen Sie bitte kurz Bescheid.' : 'Bitte sagen Sie kurz Bescheid, ob es passt.') : '',
    !ask && kind !== 'cancelled' ? 'Bitte sorgen Sie dafür, dass die Wohnung bzw. der betroffene Bereich zugänglich ist.' : '',
    kind === 'cancelled' ? 'Im Anhang finden Sie die Absage für Ihren Kalender – damit verschwindet der Eintrag.' : 'Mit dem Anhang (Termin.ics) übernehmen Sie den Termin mit einem Tipp in Ihren Kalender (iPhone, Android, Outlook).',
  ].filter(Boolean);
  const ctas: Cta[] = ask
    ? [{ label: 'Passt', url: `${link}?a=yes` }, { label: 'Passt nicht', url: `${link}?a=no`, secondary: true }]
    : kind === 'cancelled' ? [] : [{ label: 'Termin ansehen', url: link }];
  return {
    subject: `[${d.orgName}] ${subject}`.slice(0, 200),
    ...layout({
      preheader: `${when} · ${where}`,
      heading,
      paragraphs,
      ctas,
      footer: `${d.orgName}${d.emergencyPhone ? ` · Notfall: ${d.emergencyPhone}` : ''} · Wie Sie über Termine informiert werden (E-Mail, SMS oder nur im Portal), stellen Sie im Portal unter „Profil“ ein.`,
    }),
    attachments: [{ filename: icsFilename(String(d.title), String(d.startsAt)), content: appointmentIcs(d), contentType: 'text/calendar; charset=utf-8; method=PUBLISH' }],
  };
}

// ------------------------------------------------------------------------------------ SMS-Texte

const cut = (s: unknown, n: number) => { const t = String(s ?? '').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const shortAddr = (a: unknown) => cut(String(a ?? '').split(',')[0]!.replace(/straße\b/i, 'str.').replace(/Straße\b/, 'Str.'), 28);

/** Kurz halten: über 160 Zeichen (bzw. 70 mit Sonderzeichen) kostet die SMS doppelt. */
export function renderSms(template: string, d: Record<string, unknown>): string {
  const org = cut(d.orgName, 28);
  if (template === 'sms_code') return `${d.code} ist Ihr Bestätigungscode für Hauslotse (${org}). Gilt 10 Minuten.`;
  if (template !== 'appointment_sms') throw new Error(`Unbekannte SMS-Vorlage: ${template}`);
  const time = `${apptTime(d.startsAt)}–${apptTime(d.endsAt)}`;
  const t = cut(d.title, 36);
  const url = abs(d.link);
  const ask = !!d.needsConfirmation;
  switch (String(d.kind)) {
    case 'request': return `${org}: Termin "${t}" ${relDay(d.startsAt)} ${time}, ${shortAddr(d.address)}. Passt es? ${url}`;
    case 'info': return `${org}: Termin "${t}" ${relDay(d.startsAt)} ${time}, ${shortAddr(d.address)}. Details: ${url}`;
    case 'changed': return `${org}: Termin "${t}" geändert, jetzt ${relDay(d.startsAt)} ${time}. ${ask ? 'Passt es? ' : ''}${url}`;
    case 'cancelled': return `${org}: Termin "${t}" ${relDay(d.startsAt)} ${time} ist abgesagt.`;
    default: return `${org}: Erinnerung – ${relDay(d.startsAt)} ${time} "${t}", ${shortAddr(d.address)}.${ask ? ` Passt nicht? ${url}` : ''}`;
  }
}

// ------------------------------------------------------------------------------------ Worker

export interface MailWorker {
  tick(): Promise<number>;
  /** Fällige Termin-Erinnerungen in den Postausgang legen */
  reminders(): Promise<number>;
  /** Abgelaufene Testphasen sperren */
  expireTrials(): Promise<number>;
  stop(): void;
}

export function createTransport(): Transporter | null {
  return config.SMTP_URL ? nodemailer.createTransport(config.SMTP_URL) : null;
}

export function startMailWorker(
  sql: Sql,
  log: FastifyBaseLogger,
  opts: { intervalMs?: number; reminderIntervalMs?: number; transport?: Transporter | null; sms?: SmsSender | null; autostart?: boolean } = {},
): MailWorker {
  const transport = opts.transport === undefined ? createTransport() : opts.transport;
  const sms = opts.sms === undefined ? createSmsSender({ mailTransport: transport, log: (m) => log.info(m) }) : opts.sms;
  let stopped = false;
  let running = false;
  if (!transport) {
    log.warn(config.isProd ? 'SMTP_URL fehlt – E-Mails werden NICHT versendet' : 'SMTP_URL fehlt – E-Mails werden nur ins Log geschrieben (Entwicklung)');
  }

  async function tick(): Promise<number> {
    if (running) return 0;
    running = true;
    try {
      const jobs = await withWorker(sql, (tx) => tx`
        update email_outbox set status = 'sending', attempts = attempts + 1, next_attempt_at = now()
        where id in (
          select id from email_outbox
          where (status = 'pending' and next_attempt_at <= now())
             or (status = 'sending' and next_attempt_at < now() - interval '10 minutes')
          order by id limit 20 for update skip locked)
        returning id, channel, to_email, to_phone, to_name, template, data, attempts`);
      for (const j of jobs) {
        try {
          if (j.channel === 'sms') {
            if (!sms) throw new Error('SMS nicht konfiguriert (SMS_URL)');
            await sms.send({ to: j.to_phone, text: renderSms(j.template, j.data) });
            await withWorker(sql, (tx) => tx`update email_outbox set status = 'sent', sent_at = now(), data = '{}', last_error = null where id = ${j.id}`);
            continue;
          }
          const m = renderMail(j.template, j.data);
          if (transport) {
            await transport.sendMail({
              from: config.MAIL_FROM,
              to: j.to_name ? { name: j.to_name, address: j.to_email } : j.to_email,
              subject: m.subject,
              text: m.text,
              html: m.html,
              attachments: m.attachments,
              headers: { 'Auto-Submitted': 'auto-generated' },
            });
          } else if (config.isProd) {
            throw new Error('SMTP nicht konfiguriert');
          } else {
            log.info({ mail: { to: j.to_email, subject: m.subject } }, `✉️  (nicht versendet)\n${m.text}`);
          }
          await withWorker(sql, (tx) => tx`update email_outbox set status = 'sent', sent_at = now(), data = '{}', last_error = null where id = ${j.id}`);
        } catch (e) {
          const msg = (e as Error).message.slice(0, 500);
          const final = j.attempts >= 8;
          log.warn({ outboxId: j.id, attempts: j.attempts, err: msg }, 'E-Mail-Versand fehlgeschlagen');
          await withWorker(sql, (tx) => tx`update email_outbox set
              status = ${final ? 'failed' : 'pending'},
              data = ${final ? tx`'{}'::jsonb` : tx`data`},
              next_attempt_at = now() + make_interval(mins => ${2 ** Math.min(j.attempts - 1, 6)}),
              last_error = ${msg}
            where id = ${j.id}`);
        }
      }
      return jobs.length;
    } catch (e) {
      log.error(e, 'Mail-Worker');
      return 0;
    } finally {
      running = false;
    }
  }

  async function reminders(): Promise<number> {
    await expireTrials();
    try {
      const [r] = await withWorker(sql, (tx) => tx`select appt_send_reminders(make_interval(hours => ${config.APPT_REMINDER_HOURS})) as n`);
      const n = Number(r?.n ?? 0);
      if (n) log.info({ reminders: n }, 'Termin-Erinnerungen eingereiht');
      return n;
    } catch (e) {
      log.error(e, 'Termin-Erinnerungen');
      return 0;
    }
  }

  /** Abgelaufene Testphasen sperren (läuft mit den Erinnerungen, also etwa jede Minute) */
  async function expireTrials(): Promise<number> {
    try {
      const [r] = await withWorker(sql, (tx) => tx`select platform.expire_trials() as n`);
      const n = Number(r?.n ?? 0);
      if (n) log.info({ expiredTrials: n }, 'Testphasen abgelaufen – Verwaltungen gesperrt');
      return n;
    } catch (e) {
      log.error(e, 'Testphasen prüfen');
      return 0;
    }
  }

  const interval = opts.intervalMs ?? 3000;
  const remInterval = opts.reminderIntervalMs ?? 60_000;
  let timer: NodeJS.Timeout | null = null;
  let remTimer: NodeJS.Timeout | null = null;
  const loop = () => {
    if (stopped) return;
    timer = setTimeout(() => void tick().finally(loop), interval);
  };
  const remLoop = () => {
    if (stopped) return;
    remTimer = setTimeout(() => void reminders().finally(remLoop), remInterval);
  };
  if (opts.autostart !== false) {
    loop();
    remLoop();
  }
  return {
    tick,
    reminders,
    expireTrials,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (remTimer) clearTimeout(remTimer);
    },
  };
}
