/**
 * Two workspaces cannot read or write each other's rows, over EVERY table of
 * the PM module, as the application's database role (Islestone module HA; the
 * first line of Islestone's Hardening H1, same licensor).
 *
 * The tables are read from the database's own catalogue, so a table added
 * tomorrow is judged tomorrow. `rls-coverage` proves the policies are there;
 * this proves what they do. Each table is tried alone, in a transaction that is
 * always rolled back:
 *
 *   1. as the owner of the schema, with the table's CHECKs dropped and triggers
 *      and foreign keys at rest, one row is put in for each of two workspaces
 *      (what a row says does not matter here, only whose it is, and a made-up
 *      row covers the tables no suite happens to fill);
 *   2. as `app_user`, bound to the first workspace, every way of reaching the
 *      second one's row is tried.
 *
 * A refusal is one of two things and never a surprise: the policy hides or
 * refuses the row, or the role holds no such grant on the table at all.
 */
import type { PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const OURS = 'pm-two-ours';
const THEIRS = 'pm-two-theirs';

interface Column {
    readonly tbl: string;
    readonly name: string;
    readonly typ: string;
    readonly category: string;
    readonly enumLabel: string | null;
}
type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const table = (name: string): string => `"pm".${quote(name)}`;

/** A value of the column's type that a row of `whose` can hold. */
function valueFor(col: Column, whose: string): string {
    if (col.name === 'tenantId') return `'${whose}'`;
    if (col.enumLabel !== null) return `'${col.enumLabel}'::${col.typ}`;
    if (col.category === 'A') return `'{}'::${col.typ}`;
    if (col.category === 'S') return `'${whose}-${col.name}'`;
    if (col.category === 'N') return '1';
    if (col.category === 'B') return 'false';
    if (col.category === 'D') return 'now()';
    if (col.typ === 'jsonb') return `'{}'::jsonb`;
    if (col.typ === 'tsvector') return `''::tsvector`;
    if (col.typ === 'bytea') return `''::bytea`;
    throw new Error(`pm.${col.tbl}.${col.name}: no value known for the type ${col.typ}`);
}

/** What a statement did: the rows it touched, or who refused it. */
type Outcome = `${number} rows` | 'policy' | 'no grant' | `other: ${string}`;

async function attempt(tx: Tx, sql: string): Promise<Outcome> {
    await tx.$executeRawUnsafe('SAVEPOINT attempt');
    try {
        const rows = await tx.$executeRawUnsafe(sql);
        await tx.$executeRawUnsafe('RELEASE SAVEPOINT attempt');
        return `${rows} rows`;
    } catch (error) {
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT attempt');
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('violates row-level security policy')) return 'policy';
        if (message.includes('permission denied for table')) return 'no grant';
        return `other: ${message.replaceAll('\n', ' ').slice(-200)}`;
    }
}

const count = async (tx: Tx, sql: string): Promise<number> => Number((await tx.$queryRawUnsafe<Array<{ n: bigint }>>(sql))[0]!.n);

async function bind(tx: Tx, tenantId: string, heldModules: string): Promise<void> {
    await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true), set_config('app.held_modules', $2, true)`, tenantId, heldModules);
}

interface Tried {
    readonly tbl: string;
    /** Our own row, seen: the walk itself works. */
    readonly ownSeen: number;
    readonly foreignSeen: number;
    readonly unboundSeen: number;
    readonly withoutModuleSeen: number;
    readonly update: Outcome;
    readonly remove: Outcome;
    readonly insert: Outcome;
    /** Our own row, given away. */
    readonly handOver: Outcome;
}

class RolledBack extends Error {}

describeFn("the PM module's tables, between two workspaces", () => {
    let columns: Column[] = [];
    let tables: string[] = [];
    const tried: Tried[] = [];

    async function tryTable(tbl: string): Promise<Tried> {
        const mine = columns.filter((c) => c.tbl === tbl);
        const names = mine.map((c) => quote(c.name)).join(', ');
        const row = (whose: string) => `INSERT INTO ${table(tbl)} (${names}) VALUES (${mine.map((c) => valueFor(c, whose)).join(', ')})`;
        let result: Tried | null = null;
        await prisma
            .$transaction(
                async (tx) => {
                    await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '20s'`);
                    await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
                    const checks = await tx.$queryRawUnsafe<Array<{ conname: string }>>(
                        `SELECT conname FROM pg_constraint WHERE conrelid = $1::regclass AND contype IN ('c', 'x')`,
                        table(tbl),
                    );
                    for (const { conname } of checks) await tx.$executeRawUnsafe(`ALTER TABLE ${table(tbl)} DROP CONSTRAINT ${quote(conname)}`);
                    await tx.$executeRawUnsafe(row(OURS));
                    await tx.$executeRawUnsafe(row(THEIRS));

                    await tx.$executeRawUnsafe('SET LOCAL ROLE app_user');
                    await bind(tx, OURS, 'PM');
                    const seen = (whose: string) => count(tx, `SELECT count(*) AS n FROM ${table(tbl)} WHERE "tenantId" ${whose} '${OURS}'`);
                    const ownSeen = await seen('=');
                    const foreignSeen = await seen('<>');
                    const theirs = `WHERE "tenantId" = '${THEIRS}'`;
                    const update = await attempt(tx, `UPDATE ${table(tbl)} SET "tenantId" = "tenantId" ${theirs}`);
                    const remove = await attempt(tx, `DELETE FROM ${table(tbl)} ${theirs}`);
                    const insert = await attempt(tx, row('pm-two-planted').replaceAll(`'pm-two-planted'`, `'${THEIRS}'`));
                    const handOver = await attempt(tx, `UPDATE ${table(tbl)} SET "tenantId" = '${THEIRS}' WHERE "tenantId" = '${OURS}'`);
                    await bind(tx, OURS, '');
                    const withoutModuleSeen = await count(tx, `SELECT count(*) AS n FROM ${table(tbl)}`);
                    await bind(tx, '', 'PM');
                    const unboundSeen = await count(tx, `SELECT count(*) AS n FROM ${table(tbl)}`);
                    result = { tbl, ownSeen, foreignSeen, unboundSeen, withoutModuleSeen, update, remove, insert, handOver };
                    throw new RolledBack();
                },
                { maxWait: 20_000, timeout: 60_000 },
            )
            .catch((error: unknown) => {
                if (!(error instanceof RolledBack)) throw error;
            });
        if (result === null) throw new Error(`pm.${tbl}: nothing was tried`);
        return result;
    }

    beforeAll(async () => {
        columns = await prisma.$queryRawUnsafe<Column[]>(`
            SELECT c.relname AS "tbl", a.attname AS "name", format_type(a.atttypid, a.atttypmod) AS "typ", t.typcategory::text AS "category",
                   (SELECT e.enumlabel FROM pg_enum e WHERE e.enumtypid = a.atttypid ORDER BY e.enumsortorder LIMIT 1)::text AS "enumLabel"
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
              JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
              JOIN pg_type t ON t.oid = a.atttypid
             WHERE n.nspname = 'pm' AND c.relkind IN ('r', 'p') AND a.attgenerated = ''
               AND (a.attname = 'tenantId' OR (a.attnotnull AND NOT a.atthasdef))
             ORDER BY c.relname, a.attnum`);
        tables = (
            await prisma.$queryRawUnsafe<Array<{ relname: string }>>(
                `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'pm' AND c.relkind IN ('r', 'p') ORDER BY 1`,
            )
        ).map((r) => r.relname);
        for (const tbl of tables) tried.push(await tryTable(tbl));
    });

    afterAll(() => prisma.$disconnect());

    const wrong = (is: (t: Tried) => boolean, say: (t: Tried) => unknown) => tried.filter((t) => !is(t)).map((t) => `${t.tbl}: ${String(say(t))}`);

    it('walks every table of the schema, each one a workspace’s own, and sees our own row in each', () => {
        expect(tables.length).toBeGreaterThan(100);
        expect(tables.filter((t) => !columns.some((c) => c.tbl === t && c.name === 'tenantId'))).toEqual([]);
        expect(tried.map((t) => t.tbl)).toEqual(tables);
        expect(wrong((t) => t.ownSeen === 1, (t) => t.ownSeen)).toEqual([]);
    });

    it("never reads another workspace's row", () => {
        expect(wrong((t) => t.foreignSeen === 0, (t) => t.foreignSeen)).toEqual([]);
    });

    it('reads nothing with no workspace bound, and nothing for a workspace that does not hold PM', () => {
        expect(wrong((t) => t.unboundSeen === 0, (t) => t.unboundSeen)).toEqual([]);
        expect(wrong((t) => t.withoutModuleSeen === 0, (t) => t.withoutModuleSeen)).toEqual([]);
    });

    it("never changes or deletes another workspace's row", () => {
        const untouched = (o: Outcome) => o === '0 rows' || o === 'no grant';
        expect(wrong((t) => untouched(t.update), (t) => t.update)).toEqual([]);
        expect(wrong((t) => untouched(t.remove), (t) => t.remove)).toEqual([]);
    });

    it('never writes a row into another workspace, nor gives one of its own away', () => {
        const refused = (o: Outcome) => o === 'policy' || o === 'no grant';
        expect(wrong((t) => refused(t.insert), (t) => t.insert)).toEqual([]);
        expect(wrong((t) => refused(t.handOver), (t) => t.handOver)).toEqual([]);
    });

    it('was refused by the policies on nearly every table, not by missing grants alone', () => {
        expect(tried.filter((t) => t.insert === 'policy').length).toBeGreaterThan(95);
        expect(tried.filter((t) => t.update === '0 rows').length).toBeGreaterThan(80);
    });

    it('left nothing behind', async () => {
        const left = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "pm"."Project" WHERE "tenantId" LIKE 'pm-two-%'`);
        expect(Number(left[0]!.n)).toBe(0);
    });
});
