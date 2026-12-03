/**
 * Verschlüsselung kleiner Geheimnisse (z. B. SSO-Client-Secrets) mit AES-256-GCM.
 * Schlüssel wird aus APP_SECRET abgeleitet – ein Datenbank-Dump allein verrät die Secrets nicht.
 * Format: v1.<iv>.<tag>.<ciphertext> (base64url)
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { config } from '../config.js';

const key = (secret = config.APP_SECRET) => createHash('sha256').update(`hauslotse:secretbox:v1:${secret}`).digest();

export function seal(plain: string, secret?: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(secret), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), enc.toString('base64url')].join('.');
}

export function open(sealed: string, secret?: string): string {
  const [v, iv, tag, data] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || data === undefined) throw new Error('secretbox: unbekanntes Format');
  const d = createDecipheriv('aes-256-gcm', key(secret), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
}
