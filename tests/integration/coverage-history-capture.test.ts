/**
 * The coverage history records what a workspace's coverage rests on, and what
 * the mappings said (migration 20270410100000_coverage_history), on a real
 * database, through the triggers alone:
 *
 *   - each write of a link, a control or an evidence item, whoever makes it: a
 *     repository, a bulk insert, an upsert, a cascade; nothing for a write that
 *     changes nothing recorded, or that is rolled back;
 *   - the BASELINE the migration takes, with a writer running beside it;
 *   - who may read it, and that nobody may change it;
 *   - that it goes with its workspace, and that the purge does not write to it.
 *
 * `recordedState` equal to `liveState` is the claim throughout: the last row of
 * each subject is what the tables hold.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { readFileSync } from 'fs';
import path from 'path';
import { Client } from 'pg';

import { DB_AVAILABLE } from './db-helper';
import { getTestDatabaseUrl, prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { liveState, recordedState } from '../helpers/coverage-history-live';
import { evidenceGapFixtures } from '../helpers/evidence-gap-fixtures';
import { REPO_ROOT } from '../helpers/repo-files';
import { EvidenceRepository } from '@/app-layer/repositories/EvidenceRepository';
import { importMappingSet } from '@/app-layer/services/mapping-set-importer';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { runInTenantContext } from '@/lib/db-context';
import { prisma as appPrisma } from '@/lib/prisma';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const prisma = prismaTestClient() as PrismaClient;
const P = `covhist${randomUUID().slice(0, 8)}`;
const fx = evidenceGapFixtures(prisma, P);
const MIGRATION = readFileSync(path.join(REPO_ROOT, 'prisma/migrations/20270410100000_coverage_history/migration.sql'), 'utf8');
/** The baseline's statements, lifted out of the migration. */
const BASELINE = MIGRATION.slice(MIGRATION.indexOf('-- ─── 6)')).split(/^BEGIN;$/m).slice(1).map((part) => part.split(/^COMMIT;$/m)[0]);

type Row = Record<string, unknown> & { change: string };
const rowsOf = async (tenantId: string, where = 'true') =>
    prisma.$queryRawUnsafe<Row[]>(`SELECT * FROM "CoverageHistoryEvent" WHERE "tenantId" = $1 AND ${where} ORDER BY "id"`, tenantId);
/** The rows one act writes, as `SUBJECT CHANGE`. */
async function writes(tenantId: string, act: () => Promise<unknown>): Promise<string[]> {
    const [{ last }] = await prisma.$queryRawUnsafe<{ last: bigint }[]>(`SELECT coalesce(max("id"), 0) AS last FROM "CoverageHistoryEvent"`);
    await act();
    return (await rowsOf(tenantId, `"id" > ${last}`)).map((r) => `${r.subject} ${r.change}`);
}
const asAppUser = <T>(tenantId: string, fn: (tx: { $executeRawUnsafe: typeof prisma.$executeRawUnsafe; $queryRawUnsafe: typeof prisma.$queryRawUnsafe }) => Promise<T>) =>
    prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL ROLE app_user');
        await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenantId);
        return fn(tx as never);
    });

const A = `${P}-a`;
const B = `${P}-b`;
let source: { id: string; key: string };
let target: { id: string; key: string };
let R1 = '';
let R2 = '';

describeFn('the coverage history', () => {
    beforeAll(async () => {
        source = await fx.framework(`${P}-S`, ['S1', 'S2', 'S3']);
        target = await fx.framework(`${P}-T`, ['T1', 'T2']);
        R1 = fx.requirements[`${P}-S:S1`];
        R2 = fx.requirements[`${P}-S:S2`];
        await fx.tenant(A);
        await fx.tenant(B);
    });
    afterAll(() => fx.cleanup());
    afterEach(async () => {
        for (const tenantId of [A, B]) expect(await recordedState(prisma, tenantId)).toEqual(await liveState(prisma, tenantId));
    });

    describe('what is recorded', () => {
        it("a requester's writes, through the product's own repository, as app_user", async () => {
            const ctx = fx.ctx(A);
            const controls = [await fx.control(A, 'U1', []), await fx.control(A, 'U2', []), await fx.control(A, 'U3', [])];
            const evidenceId = await fx.evidence(A, 'Mine', []);
            const audited = () => prisma.auditLog.count({ where: { tenantId: A, entity: { in: ['CoverageHistoryEvent', 'RequirementMappingRevision'] } } });

            expect(await writes(A, () => runInTenantContext(ctx, (db) => EvidenceRepository.createControlLinks(db, ctx, evidenceId, controls)))).toEqual([
                'EVIDENCE_LINK ADDED', 'EVIDENCE_LINK ADDED', 'EVIDENCE_LINK ADDED',
            ]);
            // Every link is there: the bulk insert skips each one and writes nothing.
            expect(await writes(A, () => runInTenantContext(ctx, (db) => EvidenceRepository.createControlLinks(db, ctx, evidenceId, controls)))).toEqual([]);
            expect(await writes(A, () => runInTenantContext(ctx, (db) => EvidenceRepository.unlinkControl(db, ctx, evidenceId, controls[0])))).toEqual([
                'EVIDENCE_LINK REMOVED',
            ]);
            expect(await audited()).toBe(0);
        });

        it('a rolled-back write leaves no row', async () => {
            const ctx = fx.ctx(A);
            const controlId = await fx.control(A, 'RB', []);
            const evidenceId = await fx.evidence(A, 'Rolled back', []);
            expect(await writes(A, () => runInTenantContext(ctx, async (db) => {
                await EvidenceRepository.linkControl(db, ctx, evidenceId, controlId);
                throw new Error('undone');
            }).catch(() => null))).toEqual([]);
        });

        it("an evidence item's status, archive, deletion and dates, each once, and nothing else about it", async () => {
            const id = await fx.evidence(A, 'Item', [], { status: 'DRAFT' });
            const set = (data: Record<string, unknown>) => () => prisma.evidence.update({ where: { id }, data });
            const day = new Date('2031-05-01T00:00:00.000Z');
            for (const data of [
                { status: 'APPROVED' }, { nextReviewDate: day }, { retentionUntil: day }, { expiredAt: day }, { isArchived: true }, { deletedAt: day },
            ]) {
                expect([data, await writes(A, set(data))]).toEqual([data, ['EVIDENCE CHANGED']]);
                expect([data, await writes(A, set(data))]).toEqual([data, []]);
            }
            for (const data of [{ title: 'Renamed' }, { content: 'Other words' }, { deletedAt: new Date('2031-06-01') }, { folder: 'x' }]) {
                expect([data, await writes(A, set(data))]).toEqual([data, []]);
            }
            const [last] = (await rowsOf(A, `"evidenceId" = '${id}'`)).slice(-1);
            expect(last).toMatchObject({ evidenceStatus: 'APPROVED', archived: true, deleted: true, expiredAt: day, retentionUntil: day, nextReviewDate: day });
        });

        it("a control's applicability, its override on one link, its deletion and restore", async () => {
            const id = await fx.control(A, 'C', [R1, [R2, 'NOT_APPLICABLE']]);
            const link = { controlId_requirementId: { controlId: id, requirementId: R1 } };
            const upsert = (applicability: 'NOT_APPLICABLE' | null) => () =>
                prisma.controlRequirementLink.upsert({ where: link, create: { tenantId: A, controlId: id, requirementId: R1 }, update: { applicability } });
            expect(await writes(A, upsert(null))).toEqual([]);
            expect(await writes(A, upsert('NOT_APPLICABLE'))).toEqual(['REQUIREMENT_LINK CHANGED']);
            expect(await writes(A, upsert(null))).toEqual(['REQUIREMENT_LINK CHANGED']);
            expect(await writes(A, () => prisma.control.update({ where: { id }, data: { applicability: 'NOT_APPLICABLE' } }))).toEqual(['CONTROL CHANGED']);
            expect(await writes(A, () => prisma.control.update({ where: { id }, data: { name: 'Renamed', status: 'IMPLEMENTED' } }))).toEqual([]);
            expect(await writes(A, () => prisma.control.update({ where: { id }, data: { deletedAt: new Date() } }))).toEqual(['CONTROL CHANGED']);
            expect(await writes(A, () => prisma.control.update({ where: { id }, data: { deletedAt: null } }))).toEqual(['CONTROL CHANGED']);
        });

        it('a deleted control takes its links, and a deleted evidence item its own', async () => {
            const controls = [await fx.control(A, 'D1', [R1, R2]), await fx.control(A, 'D2', [R1])];
            const items = [await fx.evidence(A, 'E1', controls), await fx.evidence(A, 'E2', controls)];
            expect((await writes(A, () => prisma.control.delete({ where: { id: controls[0] } }))).sort()).toEqual([
                'CONTROL REMOVED', 'EVIDENCE_LINK REMOVED', 'EVIDENCE_LINK REMOVED', 'REQUIREMENT_LINK REMOVED', 'REQUIREMENT_LINK REMOVED',
            ]);
            expect((await writes(A, () => prisma.evidence.deleteMany({ where: { id: { in: items } } }))).sort()).toEqual([
                'EVIDENCE REMOVED', 'EVIDENCE REMOVED', 'EVIDENCE_LINK REMOVED', 'EVIDENCE_LINK REMOVED',
            ]);
        });

        it('a link re-pointed in place is one that went and one that came', async () => {
            const [one, two] = [await fx.control(A, 'P1', []), await fx.control(A, 'P2', [R1])];
            const evidenceId = await fx.evidence(A, 'Moved', [one]);
            expect(await writes(A, () => prisma.evidenceControlLink.updateMany({ where: { evidenceId }, data: { controlId: two } }))).toEqual([
                'EVIDENCE_LINK REMOVED', 'EVIDENCE_LINK ADDED',
            ]);
            expect(await writes(A, () => prisma.controlRequirementLink.updateMany({ where: { controlId: two }, data: { requirementId: R2 } }))).toEqual([
                'REQUIREMENT_LINK REMOVED', 'REQUIREMENT_LINK ADDED',
            ]);
        });

        it('a library control is nobody’s, until it is moved into a workspace', async () => {
            const lib = await prisma.control.create({ data: { tenantId: null, name: 'Library', code: `${P}-lib` } });
            expect(await prisma.$queryRawUnsafe('SELECT 1 FROM "CoverageHistoryEvent" WHERE "controlId" = $1', lib.id)).toEqual([]);
            expect(await writes(B, () => prisma.control.update({ where: { id: lib.id }, data: { tenantId: B } }))).toEqual(['CONTROL ADDED']);
            expect(await writes(B, () => prisma.control.update({ where: { id: lib.id }, data: { tenantId: null } }))).toEqual(['CONTROL REMOVED']);
            await prisma.control.delete({ where: { id: lib.id } });
        });

        it('holds ids, states and dates, and no other column', async () => {
            const columns = await prisma.$queryRawUnsafe<{ t: string; c: string[] }[]>(
                `SELECT table_name AS t, array_agg(column_name::text ORDER BY column_name) AS c FROM information_schema.columns
                  WHERE table_name IN ('CoverageHistoryEvent', 'RequirementMappingRevision', 'CoverageHistoryCapture') GROUP BY 1 ORDER BY 1`,
            );
            expect(columns).toEqual([
                { t: 'CoverageHistoryCapture', c: ['id', 'startedAt'] },
                { t: 'CoverageHistoryEvent', c: ['applicability', 'archived', 'at', 'change', 'controlId', 'deleted', 'evidenceId', 'evidenceStatus', 'expiredAt', 'id', 'nextReviewDate', 'requirementId', 'retentionUntil', 'subject', 'tenantId'] },
                { t: 'RequirementMappingRevision', c: ['at', 'change', 'id', 'mappingId', 'mappingSetId', 'sourceRequirementId', 'strength', 'targetRequirementId', 'validFrom', 'validTo'] },
            ]);
        });
    });

    it('a mapping: what the importer adds, overwrites, retires and revives, and nothing for a file read again', async () => {
        const revisions = async () =>
            (await prisma.$queryRawUnsafe<{ change: string; strength: string; live: boolean }[]>(
                `SELECT "change", "strength", "validTo" IS NULL AS live FROM "RequirementMappingRevision" WHERE "targetRequirementId" = $1 ORDER BY "id"`,
                fx.requirements[`${P}-T:T1`],
            )).map((r) => `${r.change} ${r.strength} ${r.live ? 'live' : 'retired'}`);
        const file = (entries: Array<{ source_ref: string; target_ref: string; strength: string }>) => ({
            urn: `urn:${P}:set`, name: P, source_framework_ref: source.key, target_framework_ref: target.key, mapping_entries: entries,
        });
        const load = (entries: Parameters<typeof file>[0], hash: string) =>
            prisma.$transaction((tx) => importMappingSet(tx as never, file(entries) as never, hash, { force: true }));
        const entry = (strength: string) => ({ source_ref: 'S1', target_ref: 'T1', strength });
        const other = { source_ref: 'S2', target_ref: 'T2', strength: 'RELATED' };

        await load([entry('EQUAL'), other], '1');
        await load([entry('EQUAL'), other], '1');
        expect(await revisions()).toEqual(['ADDED EQUAL live']);
        await load([entry('RELATED'), other], '2');
        await load([other], '3');
        await load([entry('RELATED'), other], '4');
        const repoint = (code: string) => prisma.requirementMapping.updateMany({
            where: { sourceRequirementId: R1 }, data: { targetRequirementId: fx.requirements[`${P}-T:${code}`] },
        });
        await repoint('T2');
        await repoint('T1');
        await prisma.requirementMappingSet.deleteMany({ where: { sourceFrameworkId: source.id } });
        expect(await revisions()).toEqual([
            'ADDED EQUAL live', 'CHANGED RELATED live', 'CHANGED RELATED retired', 'CHANGED RELATED live',
            'REMOVED RELATED live', 'ADDED RELATED live', 'REMOVED RELATED live',
        ]);
    });

    describe('the baseline', () => {
        const T = `${P}-base`;
        /** What was there before the record began: written with the triggers off. */
        const before = (sql: string, ...values: unknown[]) =>
            prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
                await tx.$executeRawUnsafe(sql, ...values);
            });
        const run = async () => { for (const sql of BASELINE) await prisma.$executeRawUnsafe(sql); };

        it('is one row for everything that exists, with a writer beside it, and a second run adds none', async () => {
            await fx.tenant(T);
            for (const c of ['c1', 'c2', 'c3']) {
                await before(`INSERT INTO "Control" ("id", "tenantId", "name", "updatedAt", "applicability") VALUES ($1, $2, 'c', now(), 'NOT_APPLICABLE')`, `${T}-${c}`, T);
                await before(`INSERT INTO "ControlRequirementLink" ("id", "tenantId", "controlId", "requirementId") VALUES ($1, $2, $1, $3)`, `${T}-${c}`, T, R1);
                await before(`INSERT INTO "Evidence" ("id", "tenantId", "type", "title", "status", "updatedAt", "retentionUntil") VALUES ($1, $2, 'TEXT', 'e', 'APPROVED', now(), '2031-01-01')`, `${T}-${c}`, T);
                await before(`INSERT INTO "EvidenceControlLink" ("id", "tenantId", "evidenceId", "controlId", "updatedAt") VALUES ($1, $2, $1, $1, now())`, `${T}-${c}`, T);
            }
            expect(await rowsOf(T)).toEqual([]);

            // Already changed when the baseline reads: its own row says what it is.
            await prisma.evidence.update({ where: { id: `${T}-c1` }, data: { status: 'REJECTED' } });
            await prisma.evidenceControlLink.delete({ where: { id: `${T}-c1` } });

            // Under way while it reads: each row's number is taken before the
            // baseline's, and nothing of it is visible to the baseline.
            let release = () => {};
            let written = () => {};
            const held = new Promise<void>((resolve) => { release = resolve; });
            const started = new Promise<void>((resolve) => { written = resolve; });
            const writer = prisma.$transaction(async (tx) => {
                await tx.evidence.update({ where: { id: `${T}-c2` }, data: { status: 'DRAFT' } });
                await tx.evidenceControlLink.delete({ where: { id: `${T}-c2` } });
                await tx.control.update({ where: { id: `${T}-c2` }, data: { applicability: 'APPLICABLE' } });
                await tx.controlRequirementLink.create({ data: { tenantId: T, controlId: `${T}-c2`, requirementId: R2 } });
                written();
                await held;
            }, { timeout: 60_000 });
            await started;
            await run();
            release();
            await writer;

            expect(await recordedState(prisma, T)).toEqual(await liveState(prisma, T));
            const baseline = await rowsOf(T, `"change" = 'BASELINE'`);
            // Three of each, less the evidence item and the link that had a row.
            expect(baseline).toHaveLength(10);
            const all = await rowsOf(T);
            await run();
            expect(await rowsOf(T)).toEqual(all);
        });

        it('began once: the start is written after the baseline and is never moved', async () => {
            const start = () => prisma.$queryRawUnsafe<{ startedAt: Date }[]>('SELECT "startedAt" FROM "CoverageHistoryCapture"');
            const [first, ...rest] = await start();
            expect(rest).toEqual([]);
            await run();
            expect(await start()).toEqual([first]);
            expect(BASELINE.at(-1)).toContain('INSERT INTO "CoverageHistoryCapture"');
            await expect(prisma.$executeRawUnsafe(`UPDATE "CoverageHistoryCapture" SET "startedAt" = now()`)).rejects.toThrow('COVERAGE_HISTORY_APPEND_ONLY');
            await expect(prisma.$executeRawUnsafe(`INSERT INTO "CoverageHistoryCapture" ("id", "startedAt") VALUES ('OTHER', now())`)).rejects.toThrow('one_row');
        });
    });

    it('gives up on a table that stays locked, and a second run finishes what the first began', async () => {
        const T = `${P}-locked`;
        const clients = [new Client({ connectionString: getTestDatabaseUrl() }), new Client({ connectionString: getTestDatabaseUrl() })];
        const [writer, deploy] = clients;
        await Promise.all(clients.map((c) => c.connect()));
        // The whole file as `migrate deploy` sends it, but for how long it waits.
        const impatient = MIGRATION.replace(`lock_timeout = '60s'`, `lock_timeout = '200ms'`);
        expect(impatient).not.toBe(MIGRATION);
        const migrate = () => deploy.query(impatient);
        const triggered = async () => (await deploy.query(
            `SELECT DISTINCT tgrelid::regclass::text AS "table" FROM pg_trigger WHERE tgname = 'coverage_history_insert' ORDER BY 1`)).rows.map((r) => r.table);
        const TABLES = ['"Control"', '"ControlRequirementLink"', '"Evidence"', '"EvidenceControlLink"', '"RequirementMapping"'];
        try {
            await fx.tenant(T);
            // As before the migration: no trigger on the five tables, and no start.
            for (const table of TABLES) for (const on of ['insert', 'update', 'delete']) await deploy.query(`DROP TRIGGER coverage_history_${on} ON ${table}`);
            await deploy.query(`SET session_replication_role = 'replica'; DELETE FROM "CoverageHistoryCapture"; RESET session_replication_role`);
            const controlId = await fx.control(T, 'Before', [R1]);

            await writer.query('BEGIN');
            await writer.query('LOCK TABLE "Control" IN ROW EXCLUSIVE MODE');
            await expect(migrate()).rejects.toMatchObject({ code: '55P03' });
            await deploy.query('ROLLBACK');
            expect(await triggered()).toEqual(['"ControlRequirementLink"', '"EvidenceControlLink"']);
            expect((await deploy.query('SELECT FROM "CoverageHistoryCapture"')).rowCount).toBe(0);
            await writer.query('COMMIT');

            // Half way, writes go on: some are recorded, some are not yet.
            await prisma.controlRequirementLink.deleteMany({ where: { controlId } });
            await prisma.control.update({ where: { id: controlId }, data: { applicability: 'NOT_APPLICABLE' } });

            await migrate();
            expect(await triggered()).toEqual(TABLES);
            expect((await deploy.query('SELECT FROM "CoverageHistoryCapture"')).rowCount).toBe(1);
            expect((await deploy.query('SHOW lock_timeout')).rows).toEqual([{ lock_timeout: '0' }]);
            expect(await recordedState(prisma, T)).toEqual(await liveState(prisma, T));
        } finally {
            await writer.query('ROLLBACK');
            await deploy.query('ROLLBACK');
            await migrate();
            await Promise.all(clients.map((c) => c.end()));
        }
    });

    describe('who may read and change it', () => {
        it('a workspace reads its own rows and never another’s', async () => {
            await fx.control(B, 'Other', [R1]);
            const seen = await asAppUser(A, (tx) => tx.$queryRawUnsafe<{ tenantId: string }[]>('SELECT DISTINCT "tenantId" FROM "CoverageHistoryEvent"'));
            expect(seen).toEqual([{ tenantId: A }]);
            expect(await asAppUser('', (tx) => tx.$queryRawUnsafe('SELECT 1 FROM "CoverageHistoryEvent"'))).toEqual([]);
        });

        it.each([
            [`INSERT INTO "CoverageHistoryEvent" ("tenantId", "subject", "change", "controlId", "applicability", "deleted") VALUES ($1, 'CONTROL', 'ADDED', 'x', 'APPLICABLE', false)`],
            [`UPDATE "CoverageHistoryEvent" SET "at" = now() WHERE "tenantId" = $1`],
            [`DELETE FROM "CoverageHistoryEvent" WHERE "tenantId" = $1`],
            [`DELETE FROM "RequirementMappingRevision" WHERE "mappingId" = $1`],
            [`UPDATE "CoverageHistoryCapture" SET "id" = $1`],
        ])('app_user holds SELECT alone: %s', async (sql) => {
            await expect(asAppUser(A, async (tx) => {
                await tx.$executeRawUnsafe(`SELECT set_config('app.purging_tenant', $1, true)`, A);
                await tx.$executeRawUnsafe(sql, A);
            })).rejects.toThrow(/permission denied/);
        });

        it('the owning role may not change or delete a row either', async () => {
            await expect(prisma.$executeRawUnsafe(`UPDATE "CoverageHistoryEvent" SET "at" = now() WHERE "tenantId" = $1`, A)).rejects.toThrow('COVERAGE_HISTORY_APPEND_ONLY');
            await expect(prisma.$executeRawUnsafe(`DELETE FROM "CoverageHistoryEvent" WHERE "tenantId" = $1`, A)).rejects.toThrow('COVERAGE_HISTORY_APPEND_ONLY');
            await expect(prisma.$executeRawUnsafe('DELETE FROM "RequirementMappingRevision"')).rejects.toThrow('COVERAGE_HISTORY_APPEND_ONLY');
        });

        it('a requester that names itself the purge still has its deletes recorded', async () => {
            const controlId = await fx.control(A, 'Purger', []);
            const evidenceId = await fx.evidence(A, 'Purged?', [controlId]);
            expect(await writes(A, () => asAppUser(A, async (tx) => {
                await tx.$executeRawUnsafe(`SELECT set_config('app.purging_tenant', $1, true)`, A);
                await tx.$executeRawUnsafe('DELETE FROM "EvidenceControlLink" WHERE "evidenceId" = $1', evidenceId);
            }))).toEqual(['EVIDENCE_LINK REMOVED']);
        });

        it('records the same when the owner of the tables is no superuser', async () => {
            const controlId = await fx.control(A, 'Owner', []);
            const role = `${P}_owner`;
            const rows = await prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
                await tx.$executeRawUnsafe(`GRANT USAGE, CREATE ON SCHEMA public TO ${role}`);
                await tx.$executeRawUnsafe(`ALTER TABLE "CoverageHistoryEvent" OWNER TO ${role}`);
                await tx.$executeRawUnsafe(`ALTER FUNCTION "coverage_history_of_requirement_link"() OWNER TO ${role}`);
                await tx.$executeRawUnsafe('SET LOCAL ROLE app_user');
                await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, A);
                await tx.$executeRawUnsafe(`INSERT INTO "ControlRequirementLink" ("id", "tenantId", "controlId", "requirementId") VALUES ($1, $2, $1, $3)`, controlId, A, R1);
                const read = await tx.$queryRawUnsafe<Row[]>(`SELECT "change" FROM "CoverageHistoryEvent" WHERE "controlId" = $1 AND "subject" = 'REQUIREMENT_LINK'`, controlId);
                await tx.$executeRawUnsafe('RESET ROLE');
                throw Object.assign(new Error('rolled back'), { read });
            }).catch((e: Error & { read?: Row[] }) => e.read ?? e);
            expect(rows).toEqual([{ change: 'ADDED' }]);
        });
    });

    it('goes with its workspace: the purge removes it and writes nothing, and another workspace keeps its own', async () => {
        const GONE = `${P}-gone`;
        await fx.tenant(GONE);
        const controlId = await fx.control(GONE, 'G', [R1]);
        await fx.evidence(GONE, 'G', [controlId]);
        const kept = await rowsOf(A);
        const other = await rowsOf(B);
        await prisma.tenant.update({ where: { id: GONE }, data: { deletedAt: new Date('2026-01-01') } });
        const [result] = await purgeSoftDeletedTenants({ tenantId: GONE });
        // The four that were there; a row written by the purge itself would still be.
        expect(result.deleted.CoverageHistoryEvent).toBe(4);
        expect(await rowsOf(GONE)).toEqual([]);
        expect(await rowsOf(A)).toEqual(kept);
        expect(await rowsOf(B)).toEqual(other);
        // Run again on the tombstone: still nothing.
        const [again] = await purgeSoftDeletedTenants({ tenantId: GONE });
        expect(again.deleted.CoverageHistoryEvent).toBeUndefined();
    });

    it('the purge of the image before this one, which names nothing, is not stopped, and leaves nothing on its second day', async () => {
        const id = `${P}-older`;
        await fx.tenant(id);
        const controlId = await fx.control(id, 'O', [R1]);
        await fx.evidence(id, 'O', [controlId]);
        const day = async () => {
            for (const table of ['CoverageHistoryEvent', 'EvidenceControlLink', 'ControlRequirementLink', 'Evidence', 'Control']) {
                await prisma.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1`, id);
            }
            return (await rowsOf(id)).length;
        };
        await expect(day()).rejects.toThrow('COVERAGE_HISTORY_APPEND_ONLY');
        await prisma.tenant.update({ where: { id }, data: { deletedAt: new Date('2026-01-01') } });
        expect([await day(), await day()]).toEqual([4, 0]);
    });

    it('goes with a workspace row that is deleted outright', async () => {
        const id = `${P}-row`;
        await prisma.tenant.create({ data: { id, name: id, slug: id } });
        await fx.control(id, 'X', []);
        await prisma.control.deleteMany({ where: { tenantId: id } });
        expect(await rowsOf(id)).toHaveLength(2);
        await deleteAuditRowsForTenants(prisma, [id]);
        await prisma.tenant.delete({ where: { id } });
        expect(await rowsOf(id)).toEqual([]);
    });

    afterAll(() => appPrisma.$disconnect());
});
