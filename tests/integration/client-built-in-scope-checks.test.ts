/**
 * #6231 (Infleqt Audit 2a) — the two built-in-scope CHECKs, widened to
 * CLIENT by `20261211160100_built_in_scope_roles_client`,
 * against a real database.
 *
 *   - both CHECKs name the role and are VALIDATED on a clean database;
 *   - the migration, replayed verbatim with an offending legacy row present,
 *     does not fail: it leaves that CHECK NOT VALID (the deploy proceeds) and
 *     validates the other — the #2745 outage shape it exists to avoid;
 *   - replayed on a clean table it validates both.
 *
 * The per-role INSERT/UPDATE refusals are in `owner-custom-role.test.ts` and
 * `custom-role-base-role-check.test.ts`, whose loops carry the role.
 */
import path from 'path';
import { readFileSync } from 'fs';
import type { PrismaClient } from '@prisma/client';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

const MEMBERSHIP_CHECK = 'TenantMembership_built_in_scope_role_no_custom_role';
const BASE_CHECK = 'TenantCustomRole_base_role_not_built_in_scope';
const MIGRATION = path.resolve(
    __dirname,
    '../../prisma/migrations/20261211160100_built_in_scope_roles_client/migration.sql',
);

/** The migration's statements, verbatim, comments stripped, one per ALTER or DO block. */
function migrationStatements(): string[] {
    const sql = readFileSync(MIGRATION, 'utf8').replace(/--[^\n]*/g, '');
    return sql
        .split(/\n\s*\n(?=\s*(?:ALTER|DO)\b)/)
        .map((s) => s.trim().replace(/;\s*$/, ''))
        .filter((s) => s.length > 0);
}

describeFn('the built-in-scope CHECKs carry CLIENT (real DB)', () => {
    let prisma: PrismaClient;
    const stamp = Date.now();

    beforeAll(async () => {
        prisma = prismaTestClient();
        await prisma.$connect();
    });
    afterAll(async () => {
        await prisma.$disconnect();
    });

    const state = (db: Pick<PrismaClient, '$queryRawUnsafe'>) =>
        db.$queryRawUnsafe<Array<{ conname: string; convalidated: boolean; def: string }>>(
            `SELECT conname, convalidated, pg_get_constraintdef(oid) AS def FROM pg_constraint
              WHERE conname IN ($1, $2) ORDER BY conname`,
            BASE_CHECK,
            MEMBERSHIP_CHECK,
        );

    it('both name the role and are validated', async () => {
        const rows = await state(prisma);
        expect(rows.map((r) => [r.conname, r.convalidated])).toEqual([
            [BASE_CHECK, true],
            [MEMBERSHIP_CHECK, true],
        ]);
        for (const r of rows) {
            expect(r.def).toContain("'CLIENT'");
            expect(r.def).toContain("'EXTERNAL_AUDITOR'");
        }
    });

    it('the migration splits into its six statements', () => {
        const s = migrationStatements();
        expect(s.map((x) => x.split(/\s+/).slice(0, 2).join(' '))).toEqual([
            'ALTER TABLE',
            'ALTER TABLE',
            'ALTER TABLE',
            'ALTER TABLE',
            'DO $$',
            'DO $$',
        ]);
    });

    async function replay(withOffendingRow: boolean) {
        const ROLLBACK = new Error('rollback: this test leaves no schema change behind');
        let seen: Array<{ conname: string; convalidated: boolean }> = [];
        await prisma
            .$transaction(
                async (tx) => {
                    if (withOffendingRow) {
                        // The pre-#3734 world for one row: a custom role built on OWNER.
                        await tx.$executeRawUnsafe(`ALTER TABLE "TenantCustomRole" DROP CONSTRAINT "${BASE_CHECK}"`);
                        const tenantId = `t-client-${stamp}`;
                        await tx.$executeRawUnsafe(
                            `INSERT INTO "Tenant" (id, name, slug, "updatedAt") VALUES ($1, $1, $1, NOW())`,
                            tenantId,
                        );
                        await tx.$executeRawUnsafe(
                            `INSERT INTO "TenantCustomRole" (id, "tenantId", name, "baseRole", "permissionsJson", "updatedAt")
                             VALUES ($1, $2, 'legacy', 'OWNER', '{}'::jsonb, NOW())`,
                            `cr-client-${stamp}`,
                            tenantId,
                        );
                    }
                    for (const statement of migrationStatements()) await tx.$executeRawUnsafe(statement);
                    seen = (await state(tx)).map(({ conname, convalidated }) => ({ conname, convalidated }));
                    throw ROLLBACK;
                },
                { timeout: 30_000 },
            )
            .catch((e) => {
                if (e !== ROLLBACK) throw e;
            });
        return seen;
    }

    it('replayed on a clean database, validates both', async () => {
        expect(await replay(false)).toEqual([
            { conname: BASE_CHECK, convalidated: true },
            { conname: MEMBERSHIP_CHECK, convalidated: true },
        ]);
    });

    it('replayed with an offending legacy row, does not fail: that CHECK stays NOT VALID, the other validates', async () => {
        expect(await replay(true)).toEqual([
            { conname: BASE_CHECK, convalidated: false },
            { conname: MEMBERSHIP_CHECK, convalidated: true },
        ]);
        // The transaction rolled back: the deployed state is untouched.
        expect((await state(prisma)).every((r) => r.convalidated)).toBe(true);
    });
});
