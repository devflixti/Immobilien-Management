/**
 * Datenbankzugriff. Grundregel: JEDE Abfrage läuft in einer Transaktion mit gesetztem Kontext
 * (Rolle, Nutzer, Organisation). Die Login-Rolle hl_app hat ohne SET ROLE keinerlei Rechte –
 * vergisst ein Codepfad den Kontext, schlägt die Abfrage fehl, statt Daten preiszugeben.
 */
import postgres from 'postgres';
import { config } from './config.js';
import type { Role } from '@hauslotse/shared';

export type Sql = postgres.Sql<Record<string, never>>;
export type Tx = postgres.TransactionSql<Record<string, never>>;

export interface DbContext {
  userId: string | null;
  orgId: string | null;
  role: Role | null;
}

const DB_ROLE: Record<Role, 'hl_staff' | 'hl_tenant'> = {
  admin: 'hl_staff',
  manager: 'hl_staff',
  caretaker: 'hl_staff',
  tenant: 'hl_tenant',
};

export function createSql(url = config.DATABASE_URL): Sql {
  return postgres(url, {
    max: 10,
    idle_timeout: 30,
    connect_timeout: 10,
    // numeric als Zahl, bigint (count) als Zahl
    types: {
      numeric: { to: 1700, from: [1700], serialize: (v: unknown) => String(v), parse: (v: string) => Number(v) },
    },
    transform: { undefined: null },
    onnotice: () => {},
  }) as unknown as Sql;
}

export const ANON: DbContext = { userId: null, orgId: null, role: null };

/** Führt fn in einer Transaktion mit Sicherheitskontext aus. */
export async function withCtx<T>(sql: Sql, ctx: DbContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const dbRole = ctx.role ? DB_ROLE[ctx.role] : 'hl_anon';
  return sql.begin(async (tx) => {
    // Rollenname kommt ausschließlich aus der festen Zuordnung oben – keine Nutzereingabe.
    await tx.unsafe(`set local role ${dbRole}`);
    await tx`select
      set_config('app.user_id', ${ctx.userId ?? ''}, true),
      set_config('app.org_id', ${ctx.orgId ?? ''}, true),
      set_config('app.role', ${ctx.role ?? ''}, true)`;
    return fn(tx as unknown as Tx);
  }) as Promise<T>;
}

/** Kontext für den Mailversand: nur Rechte auf den Postausgang. */
export async function withWorker<T>(sql: Sql, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    await tx.unsafe('set local role hl_worker');
    return fn(tx as unknown as Tx);
  }) as Promise<T>;
}

/** Kontext für Betreiber-Funktionen: anonyme DB-Rolle + Nutzer-ID (die platform.*-Funktionen prüfen selbst). */
export const operatorCtx = (userId: string): DbContext => ({ userId, orgId: null, role: null });
