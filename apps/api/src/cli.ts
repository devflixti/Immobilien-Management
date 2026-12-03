/**
 * Server-Werkzeug für Betreiber-Aufgaben, die bewusst NICHT über den Browser gehen.
 * Läuft mit der Eigentümer-Verbindung (DATABASE_OWNER_URL), also nur auf dem Server selbst.
 *
 *   pnpm --filter @hauslotse/api operator list
 *   pnpm --filter @hauslotse/api operator add  name@firma.de
 *   pnpm --filter @hauslotse/api operator remove name@firma.de
 *   pnpm --filter @hauslotse/api operator reset-link name@firma.de   # Notfall: Passwort-Link ohne Mail
 *
 * Im Container: docker compose exec app node --import tsx src/cli.ts operator list
 */
import postgres from 'postgres';
import { config } from './config.js';
import { randomToken, sha256 } from './lib/crypto.js';

const [, , area, cmd, arg] = process.argv;
const usage = (): never => {
  console.log('Nutzung: cli.ts operator <list|add|remove|reset-link> [email]');
  process.exit(1);
};

async function main() {
  if (area !== 'operator' || !cmd) usage();
  const sql = postgres(config.DATABASE_OWNER_URL, { max: 1, onnotice: () => {} });
  try {
    if (cmd === 'list') {
      const rows = await sql`select u.email, u.name, p.created_at from platform_operators p join users u on u.id = p.user_id order by u.email`;
      if (!rows.length) console.log('Keine Betreiber:innen.');
      for (const r of rows) console.log(`${r.email}\t${r.name}\tseit ${new Date(r.created_at).toLocaleDateString('de-DE')}`);
      return;
    }
    if (!arg) return usage();
    const email: string = arg;
    const [u] = await sql`select id, name from users where email = ${email}`;
    if (!u) throw new Error(`Kein Konto mit ${email}. Die Person muss zuerst ein Konto haben (z. B. per Team-Einladung).`);
    if (cmd === 'add') {
      await sql`insert into platform_operators (user_id) values (${u.id}) on conflict do nothing`;
      await sql`insert into audit_log (action, entity, entity_id, data) values ('platform.operator_added', 'user', ${u.id}, ${sql.json({ email, via: 'cli' })})`;
      console.log(`✓ ${u.name} <${email}> ist jetzt Betreiber:in.`);
    } else if (cmd === 'remove') {
      const [{ n }] = await sql`select count(*)::int as n from platform_operators` as unknown as [{ n: number }];
      if (n <= 1) throw new Error('Die letzte Betreiber-Person kann nicht entfernt werden.');
      await sql`delete from platform_operators where user_id = ${u.id}`;
      await sql`delete from sessions where user_id = ${u.id} and org_id is null`;
      await sql`insert into audit_log (action, entity, entity_id, data) values ('platform.operator_removed', 'user', ${u.id}, ${sql.json({ email, via: 'cli' })})`;
      console.log(`✓ ${email} ist keine Betreiber:in mehr.`);
    } else if (cmd === 'reset-link') {
      const token = randomToken(32);
      await sql`insert into password_resets (user_id, token_hash, expires_at, ip) values (${u.id}, ${sha256(`reset:${token}`)}, now() + interval '60 minutes', 'cli')`;
      console.log(`Einmal-Link (60 Min. gültig):\n${config.PUBLIC_URL.replace(/\/$/, '')}/reset/${token}`);
    } else usage();
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error('✗', (e as Error).message);
  process.exit(1);
});
