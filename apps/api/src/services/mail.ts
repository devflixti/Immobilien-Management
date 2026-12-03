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

export type MailTemplate = 'notification' | 'staff_invite' | 'org_invite' | 'password_reset' | 'tenant_invite';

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

export interface Rendered { subject: string; text: string; html: string }

function layout(opts: { preheader: string; heading: string; paragraphs: string[]; cta?: { label: string; url: string }; footer: string }): { text: string; html: string } {
  const text = [opts.heading, '', ...opts.paragraphs, ...(opts.cta ? ['', `${opts.cta.label}: ${opts.cta.url}`] : []), '', '—', opts.footer].join('\n');
  const html = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(opts.heading)}</title></head>
<body style="margin:0;background:#efece6;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c1c1e">
<span style="display:none;max-height:0;overflow:hidden">${esc(opts.preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fffdf9;border-radius:16px;padding:28px">
<tr><td style="font-weight:700;font-size:15px;color:#e4572e;padding-bottom:14px">🏠 Hauslotse</td></tr>
<tr><td style="font-size:22px;font-weight:700;line-height:1.25;padding-bottom:12px">${esc(opts.heading)}</td></tr>
${opts.paragraphs.map((p) => `<tr><td style="font-size:15px;line-height:1.55;padding-bottom:10px">${esc(p).replace(/\n/g, '<br>')}</td></tr>`).join('')}
${opts.cta ? `<tr><td style="padding:14px 0 18px"><a href="${esc(opts.cta.url)}" style="background:#e4572e;color:#fff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:12px;display:inline-block">${esc(opts.cta.label)}</a></td></tr>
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
    default:
      throw new Error(`Unbekannte Mail-Vorlage: ${template}`);
  }
}

// ------------------------------------------------------------------------------------ Worker

export interface MailWorker {
  tick(): Promise<number>;
  stop(): void;
}

export function createTransport(): Transporter | null {
  return config.SMTP_URL ? nodemailer.createTransport(config.SMTP_URL) : null;
}

export function startMailWorker(sql: Sql, log: FastifyBaseLogger, opts: { intervalMs?: number; transport?: Transporter | null } = {}): MailWorker {
  const transport = opts.transport === undefined ? createTransport() : opts.transport;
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
        returning id, to_email, to_name, template, data, attempts`);
      for (const j of jobs) {
        try {
          const m = renderMail(j.template, j.data);
          if (transport) {
            await transport.sendMail({
              from: config.MAIL_FROM,
              to: j.to_name ? { name: j.to_name, address: j.to_email } : j.to_email,
              subject: m.subject,
              text: m.text,
              html: m.html,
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

  const interval = opts.intervalMs ?? 3000;
  let timer: NodeJS.Timeout | null = null;
  const loop = () => {
    if (stopped) return;
    timer = setTimeout(() => void tick().finally(loop), interval);
  };
  loop();
  return {
    tick,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
