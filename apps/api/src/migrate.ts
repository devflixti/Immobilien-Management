/**
 * Migrationen ausführen (als Eigentümer). Jede Datei läuft genau einmal, in einer Transaktion.
 *   pnpm db:migrate
 */
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import postgres from 'postgres';
import { config } from './config.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

export async function migrate(ownerUrl = config.DATABASE_OWNER_URL, appPassword = config.DATABASE_APP_PASSWORD, log = console.log) {
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    await sql`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
    const done = new Set((await sql<{ name: string }[]>`select name from schema_migrations`).map((r) => r.name));
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      if (done.has(f)) continue;
      const body = await readFile(join(dir, f), 'utf8');
      await sql.begin(async (tx) => {
        await tx.unsafe(body);
        await tx`insert into schema_migrations (name) values (${f})`;
      });
      log(`✓ ${f}`);
    }
    // Passwort der Laufzeitrolle setzen (nicht im SQL-Repo, sondern aus der Umgebung)
    await sql.unsafe(`alter role hl_app with login password '${appPassword.replace(/'/g, "''")}'`);
    await sql`revoke all on schema_migrations from public`;
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  migrate().then(
    () => console.log('Migrationen aktuell.'),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
