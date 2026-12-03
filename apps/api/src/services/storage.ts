/**
 * Dateiablage. Schlüssel werden ausschließlich serverseitig erzeugt (keine Nutzereingabe im Pfad).
 * Lokales Verzeichnis für den Start; ein S3-kompatibler Speicher (z. B. Hetzner Object Storage)
 * kann dieselbe Schnittstelle implementieren – siehe ROADMAP.md.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { config } from '../config.js';

export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  remove(key: string): Promise<void>;
  /** Alle Dateien unter einem Präfix löschen (z. B. org/<id>/ beim Löschen einer Verwaltung) */
  removePrefix(prefix: string): Promise<void>;
}

const KEY_RE = /^[a-z0-9][a-z0-9/_.-]{0,300}$/i;

export function localStorage(root = config.STORAGE_DIR): Storage {
  const base = resolve(root);
  const path = (key: string) => {
    if (!KEY_RE.test(key) || key.includes('..')) throw new Error('invalid storage key');
    const p = resolve(join(base, key));
    if (!p.startsWith(base + sep)) throw new Error('invalid storage key');
    return p;
  };
  return {
    async put(key, data) {
      const p = path(key);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, data, { mode: 0o600 });
    },
    async get(key) {
      try {
        return await readFile(path(key));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
      }
    },
    async remove(key) {
      await rm(path(key), { force: true });
    },
    async removePrefix(prefix) {
      if (!/^org\/[0-9a-f-]{36}\/$/.test(prefix)) throw new Error('invalid storage prefix');
      await rm(path(prefix.slice(0, -1)), { recursive: true, force: true });
    },
  };
}
