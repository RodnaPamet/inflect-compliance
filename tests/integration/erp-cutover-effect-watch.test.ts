/**
 * P27: THE WATCH ON UNCONFIRMED EFFECTS AND THE AUTHORITY CHECK (Inflect
 * Business), against the real database: one shared task per effect whatever
 * asks, a neutral one for payroll, nothing sent or settled, and one task when
 * the areas and the invoice issuer disagree.
 */
const enqueue = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: (...args: unknown[]) => enqueue(...args) }));

import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { erpCutoverTables, openErpAreas } from '../helpers/erp-cutover-fixture';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { rawRows } from '../helpers/erp-raw-rows';
import { withSeatsFor } from '../helpers/module-seats';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { applyErpAuthorityChanged, getErpAuthorityCheck } from '@/app-layer/usecases/erp/cutover/authority-check';
import { WATCH_TASKS_MAX, applyErpEffectUnconfirmed, watchUnconfirmedErpEffects } from '@/app-layer/usecases/erp/cutover/effect-watch';
import { runModuleMaintenanceDispatch } from '@/app-layer/jobs/module-maintenance-dispatch';
import { appendErpAuthorityChangedInTx, appendErpEffectUnconfirmedInTx } from '@/app-layer/usecases/erp/cutover/events';

const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'erpwatch', { explicitT1: true });
const NOW = new Date('2026-06-15T09:00:00.000Z');
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
const hash = 'a'.repeat(64);
let owner: RequestContext;
let moved: string;
let untouched: string;

const WIPED = ['ErpFilingAttempt', 'ErpFilingObligation', 'ErpDeclarationAttempt', 'ErpDeclaration', 'ErpRoutedSource', 'ErpLostEffect', 'ErpIssuerRoute', 'ModuleOutboxEvent', 'TaskLink', 'Task'];
const wipe = () => prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
    for (const t of WIPED) await tx.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "tenantId" = ANY($1)`, w.tenants);
});

const tasks = () => prisma.task.findMany({ where: { tenantId: w.T1, sourceModule: 'ERP' }, include: { links: true }, orderBy: { createdAt: 'asc' } });
const payloadOf = async (jobName: string): Promise<ModuleEventJobPayload> => {
    const e = await prisma.moduleOutboxEvent.findFirstOrThrow({ where: { tenantId: w.T1, jobName }, orderBy: { createdAt: 'desc' } });
    // As the outbox dispatcher leaves it.
    await prisma.moduleOutboxEvent.update({ where: { id: e.id }, data: { publishedAt: new Date() } });
    return { tenantId: w.T1, outboxEventId: e.id, entityType: e.entityType, entityId: e.entityId, policyRevision: e.policyRevision };
};
const attempt = (bookId: string) => ({ tenantId: w.T1, bookId, adapterCode: 'A', attemptChannel: 'PORTAL_HANDOFF', packetHash: hash, contentHash: hash, ownerUserId: w.user.clerk, dispatchedAt: ago(30), dispatchedByUserId: w.user.clerk });
const filing = (id: string, bookId: string, ownerUserId = w.user.clerk) => [
    ['ErpFilingObligation', { tenantId: w.T1, id: `f-${id}-${w.T1}`, bookId, service: 'CIT_ANNUAL_RETURN', periodLabel: '2025', deadline: day('2026-06-30'), status: 'HANDED_OFF', authorityId: 'x', handedOffAt: ago(30), handedOffByUserId: w.user.clerk, updatedAt: NOW }],
    ['ErpFilingAttempt', { ...attempt(bookId), ownerUserId, id: `a-${id}-${w.T1}`, filingId: `f-${id}-${w.T1}`, filingService: 'CIT_ANNUAL_RETURN', attemptStatus: 'UNKNOWN' }],
] as const;
const declaration = (bookId: string) => [
    ['ErpDeclaration', { tenantId: w.T1, id: `d-${w.T1}`, bookId, declarationKind: 'CONTRIBUTIONS', periodLabel: '2026-05', declarationStatus: 'APPROVED', dueOn: day('2026-06-25'), sourceHash: hash, contentHash: hash, rulesHash: hash, blockerCount: 0, submittedByUserId: w.user.clerk, submittedAt: ago(60), decidedByUserId: w.user.controller, decidedAt: ago(50) }],
    ['ErpDeclarationAttempt', { ...attempt(bookId), id: `da-${w.T1}`, declarationId: `d-${w.T1}`, attemptService: 'NAP_D1', attemptStatus: 'UNKNOWN' }],
] as const;

beforeAll(async () => {
    await w.setUp();
    owner = await w.ctxOf(w.T1, 'owner');
    const book = async (code: string) => (await createErpBook(owner, { code, entityLabel: 'Company', taxpayerId: '123456789', openingPeriod: '2026-01' })).id;
    moved = await book('B1');
    untouched = await book('B2');
    await openErpAreas(prisma, { tenantId: w.T1, bookId: moved, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
});
afterEach(wipe);
afterAll(async () => {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.erpCutoverSignature.deleteMany({ where: { tenantId: w.T1 } });
        await tx.erpCutoverDomain.deleteMany({ where: { tenantId: w.T1 } });
        await tx.erpCutover.deleteMany({ where: { tenantId: w.T1 } });
    });
    await w.tearDown(erpCutoverTables(prisma));
    await prisma.$disconnect();
});

describe('the watch on unconfirmed effects', () => {
    it('opens one task for the effect an event names, and nothing on a repeat, from the event or the daily look', async () => {
        await rawRows(prisma, filing('1', moved));
        await runInTenantContext(owner, (db) => appendErpEffectUnconfirmedInTx(db, owner, { kind: 'FILING_ATTEMPT', id: `a-1-${w.T1}` }));
        const payload = await payloadOf('erp-unconfirmed-effect-watch');
        expect(payload).toMatchObject({ entityType: 'ErpFilingAttempt', entityId: `a-1-${w.T1}` });

        expect(await applyErpEffectUnconfirmed(payload, NOW)).toEqual({ outcome: 'WATCHED', unconfirmed: 1, opened: 1, truncated: false });
        expect(await applyErpEffectUnconfirmed(payload, NOW)).toMatchObject({ outcome: 'ALREADY_CONSUMED', opened: 0 });
        await runInTenantContext(owner, (db) => appendErpEffectUnconfirmedInTx(db, owner, { kind: 'FILING_ATTEMPT', id: `a-1-${w.T1}` }));
        expect(await applyErpEffectUnconfirmed(await payloadOf('erp-unconfirmed-effect-watch'), NOW)).toMatchObject({ outcome: 'WATCHED', opened: 0 });
        expect(await watchUnconfirmedErpEffects(w.T1, NOW)).toEqual({ outcome: 'WATCHED', unconfirmed: 1, opened: 0, truncated: false });

        const [task, ...more] = await tasks();
        expect(more).toEqual([]);
        // The clerk who handed it off, who still reads the books, finds out.
        expect(task).toMatchObject({ title: 'Find out whether a tax filing arrived', assigneeUserId: w.user.clerk, sourceModule: 'ERP' });
        expect(task.links.map((l) => [l.entityType, l.entityId])).toEqual([['CUTOVER_ITEM', `a-1-${w.T1}`]]);
        // Nothing was settled, repeated or sent.
        expect(await prisma.erpFilingAttempt.findMany({ where: { tenantId: w.T1 }, select: { attemptStatus: true } })).toEqual([{ attemptStatus: 'UNKNOWN' }]);
    });

    it('gives the task to nobody who has no seat in ERP', async () => {
        await rawRows(prisma, filing('1', moved));
        await withSeatsFor(prisma, w.T1, 'ERP', [w.user.controller], async () => {
            expect(await watchUnconfirmedErpEffects(w.T1, NOW)).toMatchObject({ unconfirmed: 1, opened: 1 });
        });
        // The clerk who handed it off cannot open it, so whoever approves finds out.
        expect(await tasks()).toMatchObject([{ assigneeUserId: w.user.controller }]);
    });

    it('tells the controller once the day has passed, whoever held the first task, and once', async () => {
        await rawRows(prisma, filing('1', moved));
        const LATE = new Date('2026-07-01T09:00:00.000Z');
        expect(await watchUnconfirmedErpEffects(w.T1, NOW)).toMatchObject({ unconfirmed: 1, opened: 1 });
        // Closed without an answer: the filing is still unconfirmed, so its day still reaches the controller.
        await prisma.task.updateMany({ where: { tenantId: w.T1, sourceModule: 'ERP' }, data: { status: 'CLOSED', completedAt: NOW } });
        expect(await watchUnconfirmedErpEffects(w.T1, LATE)).toMatchObject({ unconfirmed: 1, opened: 1 });
        expect(await watchUnconfirmedErpEffects(w.T1, LATE)).toMatchObject({ unconfirmed: 1, opened: 0 });
        const [first, second, ...more] = await tasks();
        expect(more).toEqual([]);
        expect(first).toMatchObject({ assigneeUserId: w.user.clerk, status: 'CLOSED' });
        expect(second).toMatchObject({ title: 'Overdue: Find out whether a tax filing arrived', status: 'OPEN' });
        expect([w.user.owner, w.user.controller]).toContain(second.assigneeUserId);
        expect(second.links.map((l) => [l.entityType, l.entityId])).toEqual([['CUTOVER_ITEM', `a-1-${w.T1}`]]);
        // Already late at the first look: the sender and the controller are told together.
        await wipe();
        await rawRows(prisma, filing('1', moved));
        expect(await watchUnconfirmedErpEffects(w.T1, LATE)).toMatchObject({ unconfirmed: 1, opened: 2 });
        // Sent by an approver, it goes to the other one; held by an approver who did not send it, once is enough.
        await wipe();
        await rawRows(prisma, filing('1', moved, w.user.owner));
        expect(await watchUnconfirmedErpEffects(w.T1, LATE)).toMatchObject({ opened: 2 });
        expect((await tasks()).map((t) => t.assigneeUserId)).toEqual([w.user.owner, w.user.controller]);
        await wipe();
        await rawRows(prisma, declaration(moved));
        expect(await watchUnconfirmedErpEffects(w.T1, LATE)).toMatchObject({ unconfirmed: 1, opened: 1 });
        expect(await tasks()).toHaveLength(1);
    });

    it('does nothing about an effect settled before the event was read', async () => {
        await runInTenantContext(owner, (db) => appendErpEffectUnconfirmedInTx(db, owner, { kind: 'FILING_ATTEMPT', id: `a-1-${w.T1}` }));
        expect(await applyErpEffectUnconfirmed(await payloadOf('erp-unconfirmed-effect-watch'), NOW)).toMatchObject({ outcome: 'NOTHING_UNCONFIRMED', opened: 0 });
        expect(await tasks()).toEqual([]);
    });

    it('says nothing about payroll in the title, the link or the key', async () => {
        await rawRows(prisma, declaration(moved));
        expect(await watchUnconfirmedErpEffects(w.T1, NOW)).toMatchObject({ opened: 1 });
        const [task] = await tasks();
        expect(task.title).toBe('Find out what happened to something ERP sent');
        expect(task.links.map((l) => [l.entityType, l.entityId])).toEqual([['CUTOVER_ITEM', moved]]);
        expect(task.createKey).toMatch(/^erp-unconfirmed:[0-9a-f]+$/);
        // Nobody holds payroll here, so somebody who approves is told that something waits.
        expect([w.user.owner, w.user.controller]).toContain(task.assigneeUserId);
    });

    it('the daily look leaves a book no cutover touched alone, but not what a restore lost', async () => {
        await rawRows(prisma, filing('2', untouched));
        expect(await watchUnconfirmedErpEffects(w.T1, NOW)).toMatchObject({ outcome: 'NOTHING_UNCONFIRMED', opened: 0 });
        await rawRows(prisma, [['ErpLostEffect', { tenantId: w.T1, bookId: untouched, effectKind: 'SALES_DOCUMENT', documentNumber: 7, createdAt: ago(1) }]]);
        expect(await watchUnconfirmedErpEffects(w.T1, NOW)).toMatchObject({ outcome: 'WATCHED', opened: 1 });
        expect((await tasks()).map((t) => t.title)).toEqual(['Record again what a database restore lost']);
    });

    it('opens so many a day and says there are more, and never the same twice', async () => {
        await rawRows(prisma, Array.from({ length: WATCH_TASKS_MAX + 3 }, (_, i) => ['ErpLostEffect', { tenantId: w.T1, bookId: moved, effectKind: 'SALES_DOCUMENT', documentNumber: i + 1, createdAt: ago(1) }] as const));
        expect(await watchUnconfirmedErpEffects(w.T1, NOW)).toEqual({ outcome: 'WATCHED', unconfirmed: WATCH_TASKS_MAX + 3, opened: WATCH_TASKS_MAX, truncated: true });
        expect(await watchUnconfirmedErpEffects(w.T1, NOW)).toEqual({ outcome: 'WATCHED', unconfirmed: WATCH_TASKS_MAX + 3, opened: 3, truncated: false });
        expect(await tasks()).toHaveLength(WATCH_TASKS_MAX + 3);
    }, 120_000);
});

describe('the daily fan-out', () => {
    it('asks once a day for each workspace that holds ERP, and for no other', async () => {
        const asked = () => enqueue.mock.calls.filter(([name]) => name === 'erp-unconfirmed-effect-watch');
        expect(await runModuleMaintenanceDispatch(NOW)).toMatchObject({ failed: 0, truncated: [] });
        const first = asked();
        expect(first.map((c) => c[1])).toEqual([w.T1, w.T2].sort().map((tenantId) => ({ tenantId })));
        enqueue.mockClear();
        await runModuleMaintenanceDispatch(new Date(NOW.getTime() + 3_600_000));
        // The same day has the same job ids, so the queue drops the second.
        expect(asked().map((c) => c[2])).toEqual(first.map((c) => c[2]));
    });
});

describe('the authority check', () => {
    const route = (issuer: string, revision: number, from: string) => ['ErpIssuerRoute', { tenantId: w.T1, id: `r${revision}-${w.T1}`, bookId: moved, issuer, revision, effectiveFrom: day(from), createdByUserId: w.user.owner }] as const;
    const changed = async (revision: number) => {
        await runInTenantContext(owner, (db) => appendErpAuthorityChangedInTx(db, owner, { routeId: `r${revision}-${w.T1}` }));
        return payloadOf('erp-authority-check');
    };

    it('opens one task while ERP issues and new sales still go elsewhere, and none once the route follows', async () => {
        await rawRows(prisma, [route('EXTERNAL_HANDOFF', 1, '2026-01-01')]);
        const payload = await changed(1);
        expect(await applyErpAuthorityChanged(payload, NOW)).toEqual({ outcome: 'MISMATCH', codes: ['ROUTE_STILL_EXTERNAL:SALES'], opened: 1 });
        expect(await applyErpAuthorityChanged(payload, NOW)).toMatchObject({ outcome: 'ALREADY_CONSUMED', opened: 0 });
        expect(await applyErpAuthorityChanged(await changed(1), NOW)).toMatchObject({ outcome: 'MISMATCH', opened: 0 });
        expect(await getErpAuthorityCheck(owner, moved, NOW)).toMatchObject({ cutover: true, mismatches: [{ code: 'ROUTE_STILL_EXTERNAL', area: 'SALES', count: 0 }] });
        expect(await tasks()).toHaveLength(1);
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'ERP_AUTHORITY_MISMATCH_FOUND' } })).toBe(1);

        await rawRows(prisma, [route('NATIVE_ERP', 2, '2026-06-01')]);
        expect(await applyErpAuthorityChanged(await changed(2), NOW)).toEqual({ outcome: 'AGREES', codes: [], opened: 0 });
        expect(await tasks()).toHaveLength(1);
    });

    it('leaves a book no cutover touched alone, and another workspace has none', async () => {
        expect(await getErpAuthorityCheck(owner, untouched, NOW)).toEqual({ cutover: false, mismatches: [], truncated: false });
        await expect(getErpAuthorityCheck(await w.ctxOf(w.T2, 'owner2'), moved, NOW)).rejects.toMatchObject({ status: 404 });
    });
});
