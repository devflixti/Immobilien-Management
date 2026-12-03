import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { ZodError } from 'zod';
import { isStaff, type Role } from '@hauslotse/shared';
import { config } from './config.js';
import { createSql, withCtx, type DbContext, type Sql, type Tx } from './db.js';
import { HttpError, forbidden, unauthorized } from './lib/errors.js';
import { safeEqual, sha256 } from './lib/crypto.js';
import { localStorage, type Storage } from './services/storage.js';
import { MAX_UPLOAD_BYTES } from './services/images.js';
import { authRoutes, SESSION_COOKIE } from './routes/auth.js';
import { buildingRoutes } from './routes/buildings.js';
import { memberRoutes } from './routes/members.js';
import { ticketRoutes } from './routes/tickets.js';
import { boardRoutes } from './routes/board.js';
import { miscRoutes } from './routes/misc.js';
import { platformRoutes } from './routes/platform.js';
import { onboardingRoutes } from './routes/onboarding.js';
import { ssoRoutes } from './routes/sso.js';
import { appointmentRoutes } from './routes/appointments.js';
import { startMailWorker, type MailWorker } from './services/mail.js';

/** Jede gültige Sitzung (auch Betreiber-Sitzungen ohne Verwaltung) */
export interface SessionInfo {
  sessionId: string;
  userId: string;
  csrfToken: string;
  isOperator: boolean;
  user: { id: string; name: string; email: string; phone: string | null };
}

/** Sitzung im Kontext einer Verwaltung */
export interface AuthInfo {
  sessionId: string;
  isOperator: boolean;
  userId: string;
  orgId: string;
  role: Role;
  csrfToken: string;
  user: { id: string; name: string; email: string; phone: string | null };
  org: { id: string; name: string; emergencyPhone: string | null };
}

declare module 'fastify' {
  interface FastifyRequest {
    session: SessionInfo | null;
    auth: AuthInfo | null;
    /** Abfrage im Sicherheitskontext der aktuellen Sitzung (oder anonym) */
    db<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  }
  interface FastifyInstance {
    sql: Sql;
    storage: Storage;
    mail: MailWorker | null;
  }
}

export interface AppOptions {
  sql?: Sql;
  storage?: Storage;
  logger?: boolean;
  /** Mail-Worker starten (Standard: config.MAIL_WORKER, in Tests aus) */
  mailWorker?: boolean;
}

export async function buildApp(opts: AppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? !config.isTest,
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 1024 * 1024,
  });
  const sql = opts.sql ?? createSql();
  app.decorate('sql', sql);
  app.decorate('storage', opts.storage ?? localStorage());

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'img-src': ["'self'", 'data:', 'blob:'],
        'connect-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'", "'unsafe-inline'"],
        'worker-src': ["'self'", 'blob:'],
      },
    },
    crossOriginEmbedderPolicy: false,
  });
  await app.register(cookie, { secret: config.APP_SECRET });
  await app.register(rateLimit, { global: true, max: 600, timeWindow: '1 minute' });
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 8, fields: 10 } });

  app.decorateRequest('auth', null);
  app.decorateRequest('session', null);
  app.decorateRequest('db', function <T>(this: FastifyRequest, fn: (tx: Tx) => Promise<T>) {
    const a = this.auth;
    const ctx: DbContext = a ? { userId: a.userId, orgId: a.orgId, role: a.role } : { userId: null, orgId: null, role: null };
    return withCtx(sql, ctx, fn);
  });

  // ---------------------------------------------------------------- Sitzung auflösen + CSRF
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    const token = req.cookies[SESSION_COOKIE];
    if (token && token.length < 200) {
      const rows = await withCtx(sql, { userId: null, orgId: null, role: null }, (tx) =>
        tx`select * from auth.session_get(${sha256(token)}, ${config.sessionIdle}::interval)`,
      );
      const s = rows[0];
      if (s) {
        const user = { id: s.user_id, name: s.user_name, email: s.user_email, phone: s.user_phone };
        req.session = { sessionId: s.session_id, userId: s.user_id, csrfToken: s.csrf_token, isOperator: s.is_operator, user };
      }
      if (s && s.org_id) {
        req.auth = {
          sessionId: s.session_id,
          isOperator: s.is_operator,
          userId: s.user_id,
          orgId: s.org_id,
          role: s.role,
          csrfToken: s.csrf_token,
          user: { id: s.user_id, name: s.user_name, email: s.user_email, phone: s.user_phone },
          org: { id: s.org_id, name: s.org_name, emergencyPhone: s.org_emergency_phone },
        };
      }
    }
    // Schreibende Anfragen mit Sitzung brauchen den CSRF-Token im Header (Double-Submit über /api/me).
    if (req.session && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const h = req.headers['x-csrf-token'];
      if (typeof h !== 'string' || !safeEqual(h, req.session.csrfToken)) throw new HttpError(403, 'csrf', 'Sicherheitstoken fehlt oder ist ungültig. Bitte Seite neu laden.');
    }
  });

  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', reply.getHeader('Cache-Control') ?? 'no-store');
  });

  // ---------------------------------------------------------------- Fehler
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.code, message: err.message, details: err.details });
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: 'validation', message: 'Eingaben prüfen', details: err.flatten() });
    }
    // PostgreSQL: Rechteverletzung (RLS/Grants) → 403, Eindeutigkeit → 409, eigene Fehler → 400
    const pg = err as Error & { code?: string; constraint_name?: string };
    if (pg.code === '42501') return reply.status(403).send({ error: 'forbidden', message: 'Keine Berechtigung' });
    if (pg.code === '23505') return reply.status(409).send({ error: 'duplicate', message: 'Existiert bereits' });
    if (pg.code === '23503') return reply.status(400).send({ error: 'reference', message: 'Verknüpfter Datensatz existiert nicht' });
    if (pg.code === '22P02') return reply.status(400).send({ error: 'invalid_input', message: 'Ungültige Eingabe' });
    if (pg.code === 'P0001') return reply.status(400).send({ error: err.message, message: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.code ?? 'error', message: err.message });
    req.log.error(err);
    return reply.status(500).send({ error: 'internal', message: 'Interner Fehler' });
  });

  const mailOn = opts.mailWorker ?? (config.MAIL_WORKER && !config.isTest);
  app.decorate('mail', mailOn ? startMailWorker(sql, app.log) : null);

  await app.register(authRoutes, { prefix: '/api' });
  await app.register(buildingRoutes, { prefix: '/api' });
  await app.register(memberRoutes, { prefix: '/api' });
  await app.register(ticketRoutes, { prefix: '/api' });
  await app.register(boardRoutes, { prefix: '/api' });
  await app.register(miscRoutes, { prefix: '/api' });
  await app.register(platformRoutes, { prefix: '/api' });
  await app.register(onboardingRoutes, { prefix: '/api' });
  await app.register(ssoRoutes, { prefix: '/api' });
  await app.register(appointmentRoutes, { prefix: '/api' });


  app.get('/api/health', async () => {
    await withCtx(sql, { userId: null, orgId: null, role: null }, (tx) => tx`select 1`);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Frontend ausliefern (Produktion)
  const dist = config.WEB_DIST ? resolve(config.WEB_DIST) : null;
  if (dist && existsSync(dist)) {
    await app.register(fastifyStatic, {
      root: dist,
      wildcard: true, // neue Build-Dateien ohne Neustart ausliefern
      cacheControl: false, // eigene Header unten
      setHeaders: (res, path) => {
        // Gehashte Bundles dürfen ewig gecacht werden; index.html & Service Worker nie
        if (/[\\/]assets[\\/]/.test(path)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        else res.setHeader('Cache-Control', 'no-cache');
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'not_found' });
      if (req.url.startsWith('/assets/') || req.method !== 'GET') return reply.status(404).send('Not found');
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
    });
  }

  app.addHook('onClose', async () => {
    app.mail?.stop();
    if (!opts.sql) await sql.end();
  });
  return app;
}

// ------------------------------------------------------------------ Guards
export function requireAuth(req: FastifyRequest): AuthInfo {
  if (!req.auth) throw unauthorized();
  return req.auth;
}
export function requireStaff(req: FastifyRequest): AuthInfo {
  const a = requireAuth(req);
  if (!isStaff(a.role)) throw forbidden();
  return a;
}
export function requireManager(req: FastifyRequest): AuthInfo {
  const a = requireAuth(req);
  if (a.role !== 'admin' && a.role !== 'manager') throw forbidden();
  return a;
}
export function requireSession(req: FastifyRequest): SessionInfo {
  if (!req.session) throw unauthorized();
  return req.session;
}
export function requireOperator(req: FastifyRequest): SessionInfo {
  const s = requireSession(req);
  if (!s.isOperator) throw forbidden();
  return s;
}
export function requireAdmin(req: FastifyRequest): AuthInfo {
  const a = requireAuth(req);
  if (a.role !== 'admin') throw forbidden();
  return a;
}
export function clientIp(req: FastifyRequest) {
  return req.ip;
}
export type Reply = FastifyReply;
