/**
 * P27 rule 13, FILINGS AND PAYROLL AFTER A DATABASE RESTORE (Inflect Business),
 * against the real database with row-level security live.
 *
 * What was handed off and has no answer here waits for a person, who records
 * what the official channel shows; nothing is handed off a second time, and the
 * hold is not released before that. Synthetic people; nothing leaves.
 */
import { type PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { mockedBrakes as mockDeclarationBrakes } from '../helpers/erp-declaration-brakes';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { openFilingShop, sha, type FilingShop, type Tried } from '../helpers/erp-filing-review';
import { filingDesk } from '../helpers/erp-filing-stand-in';
import { asDate, todayPlus } from '../helpers/erp-hr-fixtures';
import { egnOf } from '../helpers/erp-hr-routes';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { taxWorld } from '../helpers/erp-tax-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { hashForLookup } from '@/lib/security/encryption';
import type { RequestContext } from '@/app-layer/types';
import { listErpLostEffects, settleErpLostEffect } from '@/app-layer/usecases/erp/cutover/lost-effects';
import { recordErpFilingNotSent, recordErpFilingReceipt } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { handOffErpFilingAttempt, prepareErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import { recordEmploymentEventInTx } from '@/app-layer/usecases/erp/hr/events';
import { lockEmploymentInTx } from '@/app-layer/usecases/erp/hr/records';
import { approveSubmission, prepareSubmission, stepSubmission } from '@/app-layer/usecases/erp/hr/submissions';
import { releaseErpRestoreHold, runErpRestoreChecks } from '@/app-layer/usecases/erp/restore-checks';
import { placeErpRestoreHold, readErpRestoreStanding } from '@/app-layer/usecases/erp/restore-hold';

jest.mock('@/app-layer/usecases/erp/filing/services', () => ({ packetServiceOf: jest.requireActual('../helpers/erp-filing-stand-in').packetServiceOf }));
jest.mock('@/lib/erp/filing/brake', () => jest.requireActual('../helpers/erp-filing-stand-in').brake(jest.requireActual('@/lib/erp/filing/brake')));
jest.mock('@/lib/erp/declarations/brakes', () => mockDeclarationBrakes());
jest.mock('@/lib/erp/hr/brakes', () => ({ ERP_EMPLOYMENT_HANDOFF_ACTIVE: true, ERP_TIME_APPROVAL_ACTIVE: true }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
afterAll(async () => { await prisma.$disconnect(); });

const cmd = () => `rsf-${randomUUID()}`;
const CONTRACT = 'erp-restore-manifest/1';
const booksOf = async (tenantId: string) => (await prisma.erpBook.findMany({ where: { tenantId } })).map((b) => ({ bookId: b.id, highestNumber: 0 }));
const restoreRows = (tenantIds: string[]) => async () => {
    const q = { where: { tenantId: { in: tenantIds } } };
    await prisma.erpLostEffect.deleteMany(q);
    await prisma.erpNumberFloor.deleteMany(q);
    await prisma.moduleDispatchHold.deleteMany(q);
};
const codesOf = async (owner: RequestContext, kind: string) => (await runErpRestoreChecks(owner)).hold?.lastChecks?.find((c) => c.kind === kind)?.codes;
async function release(owner: RequestContext) {
    const passed = await runErpRestoreChecks(owner);
    expect(passed.hold?.lastChecks?.filter((c) => !c.passed)).toEqual([]);
    await releaseErpRestoreHold(owner, { expectedVersion: passed.hold?.version as number }, { republish: async () => ({ queued: 0, failed: 0 }) });
    expect((await readErpRestoreStanding(owner)).held).toBe(false);
}

describe('filings', () => {
    const w = ledgerWorld(prisma, 'erprsf');
    const t = taxWorld(prisma, w);
    const f = filingWorld(prisma, w, t);
    const desk = filingDesk(prisma, w, t, f, 'RF');
    beforeAll(() => w.setUp());
    afterAll(async () => { await w.tearDown([restoreRows(w.tenants), ...f.tables()]); });

    test('a filing on its way waits for the portal\'s answer, and a forgotten one is settled with evidence', async () => {
        const owner = await t.as('owner');
        const prepared = async () => {
            const { bookId, packetId, authorityId } = await desk.ready();
            const again = () => prepareErpFilingAttempt(owner, { packetId, authorityId, ownerUserId: owner.userId as string, commandId: cmd() });
            return { bookId, again, attempt: await again() };
        };
        const [sent, unsent, forgotten] = [await prepared(), await prepared(), await prepared()];
        for (const a of [sent, unsent]) await handOffErpFilingAttempt(owner, a.attempt.id, { expectedVersion: a.attempt.version, commandId: cmd() });

        const filings = await prisma.erpFilingAttempt.findMany({ where: { id: { in: [sent, forgotten].map((a) => a.attempt.id) } }, select: { id: true, bookId: true, filingId: true } });
        // The third was handed off after the restore point: here it still says it is ready to go.
        const placed = await placeErpRestoreHold({
            tenantSlug: w.T1, restoredFromAt: new Date(),
            manifest: { contract: CONTRACT, books: await booksOf(w.T1), effects: filings.map((a) => ({ kind: 'FILING', bookId: a.bookId, reference: a.id, sourceReference: a.filingId, day: todayPlus(0) })) },
        });
        expect(placed).toMatchObject({ lostEffects: { FILING: 1 }, madeUncertain: { filings: 2, declarations: 0, registerRecords: 0, payments: 0 } });
        const attemptOf = (id: string) => prisma.erpFilingAttempt.findUniqueOrThrow({ where: { id } });
        const held = await attemptOf(sent.attempt.id);
        expect(held.attemptStatus).toBe('UNKNOWN');
        expect(await prisma.erpFilingAttemptEvent.findFirstOrThrow({ where: { attemptId: held.id }, orderBy: { attemptVersion: 'desc' } })).toMatchObject({ toStatus: 'UNKNOWN', outcomeCodes: ['RESTORE_UNCERTAIN'] });
        // Never a second one beside it.
        expect(await reasonOf(sent.again())).toMatch(/^ERP_/);
        expect(await codesOf(owner, 'FILINGS')).toEqual(['LOST_EFFECT_OPEN', 'FILING_UNRESOLVED']);

        // A person reads the portal: it has the first, and never had the second.
        await recordErpFilingReceipt(owner, held.id, { expectedVersion: held.version, incomingNumber: '1600-1', receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: cmd() });
        const other = await attemptOf(unsent.attempt.id);
        await recordErpFilingNotSent(owner, other.id, { expectedVersion: other.version, code: 'NOT_IN_PORTAL', evidenceSha256: sha('list'), commandId: cmd() });
        expect(await codesOf(owner, 'FILINGS')).toEqual(['LOST_EFFECT_OPEN']);
        const [line] = (await listErpLostEffects(owner, { state: 'OPEN' })).items;
        expect(line).toMatchObject({ kind: 'FILING', reference: forgotten.attempt.id });
        expect(await reasonOf(settleErpLostEffect(owner, line.id, { expectedVersion: 1, settlement: 'RECORDED_AGAIN', targetId: forgotten.attempt.id }))).toBe('ERP_LOST_EFFECT_TARGET');
        expect(await reasonOf(settleErpLostEffect(owner, line.id, { expectedVersion: 1, settlement: 'SETTLED_OUTSIDE' }))).toBe('ERP_FIELD_INVALID');

        // It is recorded again as it was: handed off, and received under its own number.
        const gone = await handOffErpFilingAttempt(owner, forgotten.attempt.id, { expectedVersion: forgotten.attempt.version, commandId: cmd() }).catch((err: unknown) => err as { details?: { reason?: string } });
        if ('details' in gone) {
            // While ERP is held nothing is handed off, so the portal's receipt settles the line instead.
            expect(gone.details?.reason).toBe('MODULE_DISPATCH_HELD');
            await settleErpLostEffect(owner, line.id, { expectedVersion: 1, settlement: 'SETTLED_OUTSIDE', evidenceReference: 'PORTAL-LIST-1' });
        } else {
            await settleErpLostEffect(owner, line.id, { expectedVersion: 1, settlement: 'RECORDED_AGAIN', targetId: forgotten.attempt.id });
            const now = await attemptOf(forgotten.attempt.id);
            await recordErpFilingReceipt(owner, now.id, { expectedVersion: now.version, incomingNumber: '1600-3', receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: cmd() });
        }
        await release(owner);
    });
});

describe('payroll', () => {
    let s: FilingShop;
    beforeAll(async () => { s = await openFilingShop(prisma, 'restore-pay', ['Synthetic Test Alfa', 'Synthetic Test Beta', 'Synthetic Test Gama']); });
    afterAll(async () => {
        if (!s) return;
        await restoreRows([s.w.tenantId])();
        await s.close();
    });

    /** A hire signed today, with everything its record is made of. */
    async function hired(by: RequestContext): Promise<string> {
        const [tenantId, createdByUserId, today] = [s.w.tenantId, by.userId as string, todayPlus(0)];
        const employeeId = await s.w.shop.ws.addEmployee('Synthetic Newcomer');
        const personalIdentifier = egnOf(77);
        await prisma.erpEmployeeStatutoryRecord.create({
            data: {
                tenantId, employeeId, statutoryName: 'Синтетична Персона', identifierKind: 'EGN', personalIdentifier,
                personalIdentifierHash: hashForLookup(`${tenantId}:${personalIdentifier}`), createdByUserId, updatedByUserId: createdByUserId,
            },
        });
        const employmentNumber = 'E-9001';
        const e = await prisma.erpEmployment.create({
            data: { tenantId, bookId: s.w.bookId, employeeId, employmentNumber, scheduledStartOn: asDate(todayPlus(10)), timeZone: 'Europe/Sofia', createdByUserId },
        });
        const contract = await prisma.erpEmploymentContractVersion.create({
            data: {
                tenantId, employmentId: e.id, revision: 1, changeKind: 'INITIAL', signedOn: asDate(today), effectiveFrom: asDate(todayPlus(10)),
                positionTitle: 'Accountant', occupationCode: '24112001', contractBasis: 'INDEFINITE', workDays: [1, 2, 3, 4, 5], dailyMinutes: 480,
                startMinute: 540, breakMinutes: 60, annualLeaveDays: 20, baseSalary: '1937.45', salaryCurrency: 'EUR', contentHash: 'c'.repeat(64), createdByUserId,
            },
        });
        const event = await runInTenantContext(by, async (db) => {
            await lockEmploymentInTx(db, tenantId, e.id);
            return recordEmploymentEventInTx(db, by, {
                employment: { id: e.id, employmentNumber }, eventKind: 'HIRE', contractVersionId: contract.id, occurredOn: today, effectiveOn: todayPlus(10), terminationGround: null,
            });
        });
        return event.id;
    }

    test('declarations and a register record on their way wait for what the portals show', async () => {
        const { clerk, approver, releaser: owner, tenantId, bookId } = s.w;
        const declaration = await s.approved(await s.prepare());
        const handed = Object.values(await s.handOff(Object.values(await s.ready(declaration.id))));
        expect(handed).toHaveLength(2);

        const authorityId = await s.w.shop.ws.addAuthority();
        const eventId = await hired(clerk);
        const [drafted] = (await prepareSubmission(clerk, eventId)).submissions;
        const checked = (await stepSubmission(clerk, drafted.id, { step: 'VALIDATE', expectedVersion: drafted.version })).submissions[0];
        const signed = (await approveSubmission(approver, drafted.id, { expectedVersion: checked.version })).submissions[0];
        await stepSubmission(clerk, drafted.id, { step: 'HAND_OFF', authorityId, expectedVersion: signed.version });

        const placed = await placeErpRestoreHold({
            tenantSlug: tenantId, restoredFromAt: new Date(),
            manifest: {
                contract: CONTRACT, books: await booksOf(tenantId),
                // One the database still knows, and one declaration made and sent after the restore point.
                effects: [
                    { kind: 'REGISTER_RECORD', bookId, reference: drafted.id, sourceReference: eventId, day: todayPlus(0) },
                    { kind: 'DECLARATION', bookId, reference: 'attempt-lost', sourceReference: 'declaration-lost', day: todayPlus(0) },
                ],
            },
        });
        expect(placed).toMatchObject({ lostEffects: { DECLARATION: 1, REGISTER_RECORD: 0 }, madeUncertain: { filings: 0, declarations: 2, registerRecords: 1 } });
        const attemptOf = (id: string) => prisma.erpDeclarationAttempt.findUniqueOrThrow({ where: { id } });
        const recordOf = () => prisma.erpEmploymentSubmission.findUniqueOrThrow({ where: { id: drafted.id } });
        expect((await attemptOf(handed[0].id)).attemptStatus).toBe('UNKNOWN');
        expect(await recordOf()).toMatchObject({ status: 'UNKNOWN', outcomeCode: 'RESTORE_UNCERTAIN' });
        expect(await codesOf(owner, 'PAYROLL')).toEqual(['LOST_EFFECT_OPEN', 'DECLARATION_UNRESOLVED', 'REGISTER_RECORD_UNRESOLVED']);

        const [line] = (await listErpLostEffects(owner, { state: 'OPEN' })).items;
        await settleErpLostEffect(owner, line.id, { expectedVersion: 1, settlement: 'SETTLED_OUTSIDE', evidenceReference: 'PORTAL-LIST-2' });
        for (const [i, a] of handed.entries()) {
            const now: Tried = { ...a, version: (await attemptOf(a.id)).version, status: 'UNKNOWN' };
            await s.receipt(now, `1700-${i}`);
        }
        await stepSubmission(clerk, drafted.id, { step: 'RECEIPT', portalReference: 'IN-1', receivedOn: todayPlus(0), expectedVersion: (await recordOf()).version });
        await release(owner);
    });
});
