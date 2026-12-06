/**
 * #6046 (auditor step 17), against a real database:
 *
 *   - the retired auditor list's tables and enum are gone (`AuditorAccount`,
 *     `AuditorPackAccess`, `AuditorStatus`);
 *   - a share link always expires in the database: the CHECK
 *     `AuditPackShare_expiresAt_required` exists, was VALIDATED by the
 *     migration on a clean table, and refuses a NULL expiry on insert, in raw
 *     SQL no usecase stands in front of.
 */
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import type { PrismaClient } from '@prisma/client';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

const CHECK = 'AuditPackShare_expiresAt_required';

describeFn('the auditor list is dropped and a share link always expires (real DB, #6046)', () => {
    let prisma: PrismaClient;

    beforeAll(async () => {
        prisma = prismaTestClient();
        await prisma.$connect();
    });

    afterAll(async () => {
        await prisma.$disconnect();
    });

    it('drops both auditor-list tables and their enum', async () => {
        const tables = await prisma.$queryRaw<Array<{ account: string | null; access: string | null }>>`
            SELECT to_regclass('public."AuditorAccount"')::text AS account,
                   to_regclass('public."AuditorPackAccess"')::text AS access`;
        expect(tables[0]).toEqual({ account: null, access: null });
        const enums = await prisma.$queryRaw<Array<{ n: bigint }>>`
            SELECT COUNT(*)::bigint AS n FROM pg_type WHERE typname = 'AuditorStatus'`;
        expect(Number(enums[0].n)).toBe(0);
    });

    it('holds the expiry CHECK on AuditPackShare, validated', async () => {
        const rows = await prisma.$queryRaw<Array<{ convalidated: boolean; def: string }>>`
            SELECT c.convalidated, pg_get_constraintdef(c.oid) AS def
              FROM pg_constraint c
              JOIN pg_class t ON t.oid = c.conrelid
             WHERE c.conname = ${CHECK} AND t.relname = 'AuditPackShare'`;
        expect(rows).toHaveLength(1);
        expect(rows[0].convalidated).toBe(true);
        expect(rows[0].def).toMatch(/"expiresAt" IS NOT NULL/);
    });

    it('refuses a share link with no expiry, whatever writes it', async () => {
        // The CHECK is evaluated before the foreign keys (which are deferred
        // to the end of the statement), so placeholder ids are enough to show
        // it is the expiry that is refused.
        await expect(
            prisma.$executeRawUnsafe(
                `INSERT INTO "AuditPackShare" ("id", "tenantId", "auditPackId", "tokenHash", "createdByUserId", "expiresAt")
                 VALUES ('step17-null-expiry', 'step17-tenant', 'step17-pack', 'step17-hash', 'step17-user', NULL)`,
            ),
        ).rejects.toThrow(new RegExp(CHECK));
    });
});
