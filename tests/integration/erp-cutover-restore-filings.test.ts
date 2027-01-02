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
import { RESTORE_SIGN_OFF } from '../helpers/erp-cutover-path';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { openFilingShop, sha, type FilingShop } from '../helpers/erp-declaration-review';
import { filingDesk } from '../helpers/erp-filing-stand-in';
import { asDate, todayPlus } from '../helpers/erp-hr-fixtures';
import { egnOf } from '../helpers/erp-hr-routes';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { taxWorld } from '../helpers/erp-tax-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { hashForLookup } from '@/lib/security/encryption';
import type { RequestContext } from '@/app-layer/types';
import { listErpLostEffects, settleErpLostEffect } from '@/app-layer/usecases/erp/cutover/lost-effects';
import { listErpSettleChoices } from '@/app-layer/usecases/erp/cutover/settle-choices';
import { recordErpFilingNotSent, recordErpFilingReceipt } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { handOffErpFilingAttempt, prepareErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import { handOffAttempts } from '@/app-layer/usecases/erp/hr/declarations/attempts';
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
    await releaseErpRestoreHold(owner, { expectedVersion: passed.hold?.version as number, ...RESTORE_SIGN_OFF }, { republish: async () => ({ queued: 0, failed: 0 }) });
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
            manifest: { contract: CONTRACT, books: await booksOf(w.T1), effects: [
                ...filings.map((a) => ({ kind: 'FILING', bookId: a.bookId, reference: a.id, sourceReference: a.filingId, day: todayPlus(0) })),
                // A second attempt at the first one's filing, made after the restore point.
                ...filings.filter((a) => a.id === sent.attempt.id).map((a) => ({ kind: 'FILING', bookId: a.bookId, reference: 'attempt-lost', sourceReference: a.filingId, day: todayPlus(0) })),
            ] },
        });
        expect(placed).toMatchObject({ lostEffects: { FILING: 2 }, madeUncertain: { filings: 2, declarations: 0, registerRecords: 0, payments: 0 } });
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
        const lost = (await listErpLostEffects(owner, { state: 'OPEN' })).items;
        const line = lost.find((e) => e.reference === forgotten.attempt.id)!;
        const second = lost.find((e) => e.reference === 'attempt-lost')!;
        // Not handed off here yet, and an older attempt about the same filing is not the lost one made again.
        expect(await reasonOf(settleErpLostEffect(owner, line.id, { expectedVersion: 1, settlement: 'RECORDED_AGAIN', targetId: forgotten.attempt.id }))).toBe('ERP_LOST_EFFECT_TARGET');
        expect(await reasonOf(settleErpLostEffect(owner, second.id, { expectedVersion: 1, settlement: 'RECORDED_AGAIN', targetId: sent.attempt.id }))).toBe('ERP_LOST_EFFECT_TARGET');
        // So neither is offered, and somebody who does not approve is offered nothing.
        for (const e of [line, second]) expect(await listErpSettleChoices(owner, e.id)).toEqual({ items: [], truncated: false, withheld: 0 });
        expect(await reasonOf(listErpSettleChoices(await t.as('clerk'), line.id))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        // One that left after the restore point is.
        await prisma.$transaction([
            prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
            prisma.erpFilingAttempt.update({ where: { id: sent.attempt.id }, data: { dispatchedAt: new Date() } }),
        ]);
        expect((await listErpSettleChoices(owner, second.id)).items).toMatchObject([{ id: sent.attempt.id, label: '1600-1 · № 1', amount: null }]);
        await settleErpLostEffect(owner, second.id, { expectedVersion: 1, settlement: 'CONFIRMED_ABSENT', evidenceReference: 'PORTAL-LIST-1' });
        expect(await reasonOf(settleErpLostEffect(owner, line.id, { expectedVersion: 1, settlement: 'SETTLED_OUTSIDE' }))).toBe('ERP_FIELD_INVALID');

        // While ERP is held nothing is handed off, so the portal's receipt settles the line.
        const { id, version: expectedVersion } = forgotten.attempt;
        const handOff = (more: { recordsLostEffectId?: string } = {}) => handOffErpFilingAttempt(owner, id, { expectedVersion, commandId: cmd(), ...more });
        expect(await reasonOf(handOff())).toBe('MODULE_DISPATCH_HELD');
        await settleErpLostEffect(owner, line.id, { expectedVersion: 1, settlement: 'SETTLED_OUTSIDE', evidenceReference: 'PORTAL-LIST-1' });
        await release(owner);

        // Released, it is still the filing the portal has: not handed off again, only recorded, and by name.
        expect(await reasonOf(handOff())).toBe('ERP_HAND_OFF_SETTLED_OUTSIDE');
        expect(await reasonOf(handOff({ recordsLostEffectId: second.id }))).toBe('ERP_HAND_OFF_LOST_EFFECT');
        expect(await handOff({ recordsLostEffectId: line.id })).toMatchObject({ id, replayed: false });
        expect(await prisma.erpLostEffect.findUniqueOrThrow({ where: { id: line.id } })).toMatchObject({ settledCode: 'SETTLED_OUTSIDE', recordedTargetId: id, recordedByUserId: owner.userId });
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'ERP_LOST_EFFECT_RECORDED_HERE', entityId: line.id } })).toBe(1);
        const now = await attemptOf(id);
        await recordErpFilingReceipt(owner, now.id, { expectedVersion: now.version, incomingNumber: '1600-3', receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: cmd() });
    });
});

describe('payroll', () => {
    let s: FilingShop;
    beforeAll(async () => { s = await openFilingShop(prisma, 'restore-pay', ['Синтетичен Тест Алфа', 'Синтетичен Тест Бета', 'Синтетичен Тест Гама']); });
    afterAll(async () => {
        if (!s) return;
        await restoreRows([s.w.tenantId])();
        await s.close();
    });

    /** A hire signed today, with everything its record is made of. */
    async function hired(by: RequestContext, nth: number): Promise<string> {
        const [tenantId, createdByUserId, today] = [s.w.tenantId, by.userId as string, todayPlus(0)];
        const employeeId = await s.w.shop.ws.addEmployee(`Synthetic Newcomer ${nth}`);
        const personalIdentifier = egnOf(76 + nth);
        await prisma.erpEmployeeStatutoryRecord.create({
            data: {
                tenantId, employeeId, statutoryName: 'Синтетична Персона', identifierKind: 'EGN', personalIdentifier,
                personalIdentifierHash: hashForLookup(`${tenantId}:${personalIdentifier}`), createdByUserId, updatedByUserId: createdByUserId,
            },
        });
        const employmentNumber = `E-900${nth}`;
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
        const signedRecord = async (nth: number) => {
            const eventId = await hired(clerk, nth);
            const [made] = (await prepareSubmission(clerk, eventId)).submissions;
            const checked = (await stepSubmission(clerk, made.id, { step: 'VALIDATE', expectedVersion: made.version })).submissions[0];
            return { eventId, record: (await approveSubmission(approver, made.id, { expectedVersion: checked.version })).submissions[0] };
        };
        const { eventId, record: drafted } = await signedRecord(1);
        await stepSubmission(clerk, drafted.id, { step: 'HAND_OFF', authorityId, expectedVersion: drafted.version });
        // Handed off after the restore point: here it is still signed and waiting.
        const waiting = await signedRecord(2);

        const placed = await placeErpRestoreHold({
            tenantSlug: tenantId, restoredFromAt: new Date(),
            manifest: {
                contract: CONTRACT, books: await booksOf(tenantId),
                // One the database still knows, a declaration made and sent after the restore point, a second filing of the one above, and a record.
                effects: [
                    { kind: 'REGISTER_RECORD', bookId, reference: drafted.id, sourceReference: eventId, day: todayPlus(0) },
                    { kind: 'DECLARATION', bookId, reference: 'attempt-lost', sourceReference: 'declaration-lost', day: todayPlus(0) },
                    { kind: 'DECLARATION', bookId, reference: 'attempt-again', sourceReference: declaration.id, day: todayPlus(0) },
                    { kind: 'REGISTER_RECORD', bookId, reference: waiting.record.id, sourceReference: waiting.eventId, day: todayPlus(0) },
                ],
            },
        });
        expect(placed).toMatchObject({ lostEffects: { DECLARATION: 2, REGISTER_RECORD: 1 }, madeUncertain: { filings: 0, declarations: 2, registerRecords: 1 } });
        const attemptOf = (id: string) => prisma.erpDeclarationAttempt.findUniqueOrThrow({ where: { id } });
        const recordOf = () => prisma.erpEmploymentSubmission.findUniqueOrThrow({ where: { id: drafted.id } });
        expect((await attemptOf(handed[0].id)).attemptStatus).toBe('UNKNOWN');
        expect(await recordOf()).toMatchObject({ status: 'UNKNOWN', outcomeCode: 'RESTORE_UNCERTAIN' });
        expect(await codesOf(owner, 'PAYROLL')).toEqual(['LOST_EFFECT_OPEN', 'DECLARATION_UNRESOLVED', 'REGISTER_RECORD_UNRESOLVED']);

        const lines = new Map((await listErpLostEffects(owner, { state: 'OPEN' })).items.map((e) => [e.reference, e.id]));
        const lineOf = (reference: string) => lines.get(reference) as string;
        // The attempt the backup kept left before the restore point, so it is not the lost one.
        expect(await reasonOf(settleErpLostEffect(owner, lineOf('attempt-again'), { expectedVersion: 1, settlement: 'RECORDED_AGAIN', targetId: handed[0].id }))).toBe('ERP_LOST_EFFECT_TARGET');
        for (const id of lines.values()) await settleErpLostEffect(owner, id, { expectedVersion: 1, settlement: 'SETTLED_OUTSIDE', evidenceReference: 'PORTAL-LIST-2' });
        // The portal never had the pair the backup kept; it has the one made after the restore point.
        for (const a of handed) await s.notSent({ ...a, version: (await attemptOf(a.id)).version, status: 'UNKNOWN' });
        await stepSubmission(clerk, drafted.id, { step: 'RECEIPT', portalReference: 'IN-1', receivedOn: todayPlus(0), expectedVersion: (await recordOf()).version });
        await release(owner);

        // What the portals have is not handed off a second time, only recorded, each by naming its own missing record.
        const { id: recordId, version: expectedVersion } = waiting.record;
        const sendRecord = (recordsLostEffectId?: string) => stepSubmission(clerk, recordId, { step: 'HAND_OFF', authorityId, expectedVersion, recordsLostEffectId });
        expect(await reasonOf(sendRecord())).toBe('ERP_HAND_OFF_SETTLED_OUTSIDE');
        expect(await reasonOf(sendRecord(lineOf('attempt-again')))).toBe('ERP_HAND_OFF_LOST_EFFECT');
        await sendRecord(lineOf(recordId));
        expect((await prisma.erpEmploymentSubmission.findUniqueOrThrow({ where: { id: recordId } })).handedOffAt).not.toBeNull();

        const again = Object.values(await s.ready(declaration.id));
        const sendAgain = (recordsLostEffectId?: string) => handOffAttempts(clerk, {
            attempts: again.map((a, i) => ({ attemptId: a.id, expectedVersion: a.version, ...(i === 0 && recordsLostEffectId ? { recordsLostEffectId } : {}) })), commandId: cmd(),
        });
        expect(await reasonOf(sendAgain())).toBe('ERP_HAND_OFF_SETTLED_OUTSIDE');
        expect((await sendAgain(lineOf('attempt-again'))).attempts).toHaveLength(2);
    });
});
