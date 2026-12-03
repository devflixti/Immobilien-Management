/**
 * SMS-Versand. Der Anbieter wird über SMS_URL gewählt:
 *   seven://API_KEY                       seven.io (Berlin, DSGVO, ca. 7,5 ct/SMS nach Deutschland)
 *   twilio://ACCOUNT_SID:AUTH_TOKEN@FROM   Twilio (FROM = Absendernummer oder Messaging-Service-SID)
 *   mail:                                  Test-Server: SMS landen als E-Mail im Testpostfach (Mailpit)
 *   log:                                   nur ins Log schreiben
 * Ohne SMS_URL: in der Entwicklung „log:“, in Produktion ist SMS abgeschaltet.
 *
 * Die SMS-Aufträge liegen im selben Postausgang wie E-Mails (channel = 'sms') und laufen
 * durch denselben Worker mit Wiederholungen – siehe services/mail.ts.
 */
import type { Transporter } from 'nodemailer';
import { config } from '../config.js';

export interface SmsMessage { to: string; text: string }
export interface SmsSender { name: string; send(m: SmsMessage): Promise<void> }

type Fetch = typeof fetch;

export function smsUrl(): string | null {
  if (config.SMS_URL) return config.SMS_URL;
  return config.isProd ? null : 'log:';
}

/** Kann dieser Server SMS verschicken? */
export const smsAvailable = () => smsUrl() !== null;

export function createSmsSender(opts: { url?: string | null; fetch?: Fetch; mailTransport?: Transporter | null; log?: (msg: string) => void } = {}): SmsSender | null {
  const url = opts.url === undefined ? smsUrl() : opts.url;
  if (!url) return null;
  const f = opts.fetch ?? fetch;
  const log = opts.log ?? ((m: string) => console.log(m));
  const u = new URL(url);
  switch (u.protocol) {
    case 'log:':
      return { name: 'log', async send(m) { log(`📱 SMS an ${m.to} (nicht versendet):\n${m.text}`); } };
    case 'mail:': {
      const t = opts.mailTransport;
      return {
        name: 'mail',
        async send(m) {
          if (!t) { log(`📱 SMS an ${m.to} (kein SMTP für Test-Zustellung):\n${m.text}`); return; }
          await t.sendMail({
            from: config.MAIL_FROM,
            to: `sms-${m.to.replace(/\D/g, '')}@sms.test`,
            subject: `SMS an ${m.to}`,
            text: m.text,
          });
        },
      };
    }
    case 'seven:': {
      const key = decodeURIComponent(u.hostname || u.username);
      return {
        name: 'seven',
        async send(m) {
          const res = await f('https://gateway.seven.io/api/sms', {
            method: 'POST',
            headers: { 'X-Api-Key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ to: m.to, text: m.text, from: config.SMS_FROM }),
          });
          const body = await res.text();
          let code = body.trim().split(/\s/)[0];
          try { const j = JSON.parse(body) as { success?: string | number }; code = String(j.success); } catch { /* Text-Antwort */ }
          if (!res.ok || code !== '100') throw new Error(`seven.io: HTTP ${res.status}, Code ${code}`);
        },
      };
    }
    case 'twilio:': {
      const sid = decodeURIComponent(u.username);
      const token = decodeURIComponent(u.password);
      const from = decodeURIComponent(u.hostname);
      return {
        name: 'twilio',
        async send(m) {
          const params = new URLSearchParams({ To: m.to, Body: m.text });
          if (from.startsWith('MG')) params.set('MessagingServiceSid', from); else params.set('From', from);
          const res = await f(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
            method: 'POST',
            headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: params.toString(),
          });
          if (!res.ok) throw new Error(`Twilio: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
        },
      };
    }
    default:
      throw new Error(`Unbekannter SMS-Anbieter in SMS_URL: ${u.protocol}`);
  }
}

// ------------------------------------------------------------------ Telefonnummern

/**
 * Normalisiert eine Eingabe auf E.164 (+491701234567). Deutsche Schreibweisen wie „0170 1234567“
 * werden als +49 gelesen. Nur Länder aus SMS_ALLOWED_PREFIXES sind erlaubt (Schutz vor teuren
 * Auslandszielen / SMS-Pumping).
 */
export function normalizePhone(input: string, allowed = config.SMS_ALLOWED_PREFIXES): string | null {
  let s = input.trim().replace(/[\s()./-]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  else if (s.startsWith('0')) s = '+49' + s.slice(1);
  if (!/^\+[1-9]\d{6,14}$/.test(s)) return null;
  if (s.startsWith('+490')) return null;
  const prefixes = allowed.split(',').map((p) => p.trim()).filter(Boolean);
  if (prefixes.length && !prefixes.some((p) => s.startsWith(p))) return null;
  return s;
}

/** „+491701234567“ → „+49 170 •••• 567“ für die Anzeige */
export const maskPhone = (p: string) => `${p.slice(0, 3)} ${p.slice(3, 6)} •••• ${p.slice(-3)}`;
