import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { migrate } from '../src/migrate.js';
import { buildApp } from '../src/server.js';
import { createSql } from '../src/db.js';
import { localStorage } from '../src/services/storage.js';
import { hashPassword } from '../src/lib/crypto.js';

const ADMIN_URL = process.env.TEST_PG_ADMIN_URL ?? 'postgres://postgres@localhost:5432/postgres';
export const TEST_DB = process.env.TEST_DB ?? 'hl_test';
const base = new URL(ADMIN_URL);
export const ownerUrl = () => { const u = new URL(base); u.pathname = `/${TEST_DB}`; return u.toString(); };
export const appUrl = () => { const u = new URL(base); u.username = 'hl_app'; u.password = 'hl_app_test_password'; u.pathname = `/${TEST_DB}`; return u.toString(); };

export async function freshDatabase() {
  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${TEST_DB} with (force)`);
  await admin.unsafe(`create database ${TEST_DB}`);
  await admin.end();
  await migrate(ownerUrl(), 'hl_app_test_password', () => {});
}

export async function createTestApp(): Promise<{ app: FastifyInstance; owner: postgres.Sql }> {
  const storageDir = await mkdtemp(join(tmpdir(), 'hl-storage-'));
  const app = await buildApp({ sql: createSql(appUrl()), storage: localStorage(storageDir), logger: false });
  const owner = postgres(ownerUrl(), { max: 2, onnotice: () => {} });
  return { app, owner };
}

/** Client mit Cookie + CSRF-Token – verhält sich wie ein Browser. */
export class Client {
  cookie = '';
  csrf = '';
  constructor(private app: FastifyInstance, public label = 'client') {}

  private capture(res: LightMyRequestResponse) {
    const set = res.headers['set-cookie'];
    const list = Array.isArray(set) ? set : set ? [set] : [];
    for (const c of list) {
      const m = /^hl_session=([^;]*)/.exec(c);
      if (m) this.cookie = m[1] ? `hl_session=${m[1]}` : '';
    }
  }

  async refreshCsrf() {
    const r = await this.req('GET', '/api/me');
    if (r.statusCode === 200) this.csrf = r.json().csrfToken;
    return r;
  }

  async req(method: string, url: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
    const headers: Record<string, string> = { ...extraHeaders };
    if (this.cookie) headers.cookie = this.cookie;
    if (this.csrf && method !== 'GET') headers['x-csrf-token'] = this.csrf;
    const res = await this.app.inject({ method: method as never, url, headers, ...(body !== undefined ? { payload: body as never } : {}) });
    this.capture(res);
    return res;
  }
  get = (url: string) => this.req('GET', url);
  post = (url: string, body?: unknown) => this.req('POST', url, body ?? {});
  patch = (url: string, body: unknown) => this.req('PATCH', url, body);
  del = (url: string) => this.req('DELETE', url);

  async login(email: string, password: string) {
    const r = await this.post('/api/auth/login', { email, password });
    if (r.statusCode !== 200) throw new Error(`login ${email}: ${r.statusCode} ${r.body}`);
    await this.refreshCsrf();
    return this;
  }
}

export const PW = 'Sicher-Passwort-123';

/** Weitere Organisation direkt anlegen (die API erlaubt nur die Ersteinrichtung). */
export async function createOrgDirect(owner: postgres.Sql, orgName: string, email: string) {
  const hash = await hashPassword(PW);
  const [o] = await owner`insert into organizations (name) values (${orgName}) returning id`;
  const [u] = await owner`insert into users (email, name, password_hash) values (${email}, ${'Admin ' + orgName}, ${hash}) returning id`;
  await owner`insert into memberships (org_id, user_id, role) values (${o!.id}, ${u!.id}, 'admin')`;
  return { orgId: o!.id as string, userId: u!.id as string };
}

/** Minimales JPEG mit EXIF (inkl. Kamera-Infos) erzeugen */
export async function jpegWithExif() {
  const sharp = (await import('sharp')).default;
  return sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 120, b: 40 } } })
    .jpeg()
    .withExif({ IFD0: { Make: 'GeheimKamera', Model: 'X1', Artist: 'Max Mustermann' } })
    .toBuffer();
}

export function multipart(files: Array<{ name: string; data: Buffer; type: string }>) {
  const boundary = '----hltest' + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];
  for (const f of files) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${f.name}"\r\nContent-Type: ${f.type}\r\n\r\n`));
    parts.push(f.data, Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}
