import { z } from 'zod';

const bool = (def: 'true' | 'false') => z.enum(['true', 'false', '1', '0']).default(def).transform((v) => v === 'true' || v === '1');
const DEV_SECRET = 'dev-only-secret-change-me-dev-only-secret-change-me';

const env = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().default(3000),
    HOST: z.string().default('0.0.0.0'),
    /** Laufzeitverbindung als hl_app (ohne eigene Rechte, nur SET ROLE) */
    DATABASE_URL: z.string().default('postgres://hl_app:hl_app_dev_password@localhost:5432/hl_dev'),
    /** Eigentümer-Verbindung – nur für Migrationen */
    DATABASE_OWNER_URL: z.string().default('postgres://postgres@localhost:5432/hl_dev'),
    /** Passwort, das die Migration für hl_app setzt */
    DATABASE_APP_PASSWORD: z.string().min(12).default('hl_app_dev_password'),
    /** Öffentliche Basis-URL (für Einladungslinks/QR-Codes) */
    PUBLIC_URL: z.string().url().default('http://localhost:5173'),
    STORAGE_DIR: z.string().default('./storage'),
    /** Sitzung: absolute Laufzeit und Leerlauf-Timeout */
    SESSION_TTL_DAYS: z.coerce.number().default(30),
    SESSION_IDLE_DAYS: z.coerce.number().default(14),
    /** Pfad zum gebauten Frontend (wird in Produktion mit ausgeliefert) */
    WEB_DIST: z.string().optional(),
    /** OpenStreetMap-Dienste (öffentliche Instanzen haben Nutzungsregeln – eigene Instanz empfohlen) */
    NOMINATIM_URL: z.string().url().default('https://nominatim.openstreetmap.org'),
    OVERPASS_URL: z.string().url().default('https://overpass-api.de/api/interpreter'),
    OSM_USER_AGENT: z.string().default('Hauslotse/0.1 (self-hosted property management)'),
    /** „true“ hinter Reverse-Proxy (Caddy/Traefik), damit IP & Protokoll stimmen. Achtung: z.coerce.boolean wäre bei "false" true. */
    TRUST_PROXY: bool('false'),
    /** Geheimnis für signierte Cookies (SSO-Ablauf) und die Verschlüsselung gespeicherter SSO-Client-Secrets. Mind. 32 Zeichen. */
    APP_SECRET: z.string().min(32).default(DEV_SECRET),
    /** SMTP-Zugang, z. B. smtps://benutzer:passwort@smtp.example.com:465. Leer = Mails werden nur ins Log geschrieben. */
    SMTP_URL: z.string().optional(),
    MAIL_FROM: z.string().default('Hauslotse <no-reply@localhost>'),
    /** Versand-Worker im API-Prozess starten (bei mehreren Instanzen ist das dank SKIP LOCKED unkritisch) */
    MAIL_WORKER: bool('true'),
    /** Nur für Tests/lokale Identitätsanbieter ohne HTTPS */
    OIDC_ALLOW_INSECURE: bool('false'),
  })
  .parse(process.env);

if (env.NODE_ENV === 'production' && env.APP_SECRET === DEV_SECRET) {
  throw new Error('APP_SECRET muss in Produktion gesetzt werden (openssl rand -base64 48)');
}

export const config = {
  ...env,
  isProd: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',
  sessionTtl: `${env.SESSION_TTL_DAYS} days`,
  sessionIdle: `${env.SESSION_IDLE_DAYS} days`,
};
export type Config = typeof config;
