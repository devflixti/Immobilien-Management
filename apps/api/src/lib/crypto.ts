import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';

/** Argon2id mit OWASP-Parametern (19 MiB, 2 Iterationen). */
const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
export const hashPassword = (pw: string) => hash(pw, ARGON);
export const verifyPassword = async (hashStr: string, pw: string) => {
  try {
    return await verify(hashStr, pw);
  } catch {
    return false;
  }
};
/** Konstanter Aufwand auch bei unbekannter E-Mail (gegen Nutzer-Enumeration über Zeitmessung). */
let dummyHash: Promise<string> | null = null;
export const burnPasswordCheck = async (pw: string) => {
  dummyHash ??= hashPassword('dummy-password-for-timing');
  await verifyPassword(await dummyHash, pw);
};

export const sha256 = (s: string) => createHash('sha256').update(s).digest();
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

/** Einladungscode: 12 Zeichen aus eindeutigem Alphabet (keine 0/O, 1/I/L) → ~59 Bit. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function inviteCode(): string {
  let s = '';
  for (let i = 0; i < 12; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}
/** Normalisiert Eingaben wie „abcd efgh-ijkl“ → „ABCD-EFGH-IJKL“ für den Hash. */
export function normalizeInviteCode(input: string): string {
  const c = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 12 ? `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8, 12)}` : c;
}
export const hashInviteCode = (code: string) => sha256(`invite:${normalizeInviteCode(code)}`);

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
