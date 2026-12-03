import { z } from 'zod';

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
    TRUST_PROXY: z.enum(['true', 'false', '1', '0']).default('false').transform((v) => v === 'true' || v === '1'),
  })
  .parse(process.env);

export const config = {
  ...env,
  isProd: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',
  sessionTtl: `${env.SESSION_TTL_DAYS} days`,
  sessionIdle: `${env.SESSION_IDLE_DAYS} days`,
};
export type Config = typeof config;
