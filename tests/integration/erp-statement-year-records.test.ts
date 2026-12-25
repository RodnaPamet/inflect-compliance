/**
 * What a year's statements rest on, against the real database: the reporting
 * profile and the prior year's filed figures. Each refusal by its reason code,
 * what a repeated command returns, and what a file of the statements refuses.
 */
import { PrismaClient, type Prisma } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { command, components, statementsFixture, type StatementsCompany } from '../helpers/erp-statements-fixture';
import { decideErpStatementComparative, listErpStatementComparatives, proposeErpStatementComparative, type ProposeErpStatementComparativeInput } from '@/app-layer/usecases/erp/statements/comparatives';
import { decideErpReportingProfile, listErpReportingProfiles, proposeErpReportingProfile, type ProposeErpReportingProfileInput } from '@/app-layer/usecases/erp/statements/profiles';
import { getErpStatementLine, readErpStatementFile } from '@/app-layer/usecases/erp/statements/drilldown';
import { prepareErpStatements } from '@/app-layer/usecases/erp/statements/sets';
import type { StoredStatements } from '@/lib/erp/statements/content';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpfyr', { explicitT1: true });
const f = statementsFixture(prisma, w);

const APPROVE = { expectedVersion: 1, decision: 'APPROVE' } as const;
const reject = (code: 'FACTS_WRONG' | 'EVIDENCE_MISSING' | 'OTHER', expectedVersion = 1) => ({ expectedVersion, decision: 'REJECT', code }) as const;
/** The whole refusal, for the ones that say which line or part is wrong. */
const refusalOf = (p: Promise<unknown>) => p.then(() => 'resolved', (e: { details?: unknown }) => e.details);
const auditRows = (entityId: string, action: string) => prisma.auditLog.count({ where: { tenantId: w.T1, entityId, action } });

beforeAll(() => w.setUp());
afterAll(async () => {
    await f.tearDown();
    await prisma.$disconnect();
});

describe('the prior year as it was filed', () => {
    let c: StatementsCompany;
    const balanced = [{ line: 'BS.B.IV.2', amount: '100000.00' }, { line: 'BS.C.I', amount: '100000.00' }];
    const input = (over: Partial<ProposeErpStatementComparativeInput> = {}): ProposeErpStatementComparativeInput => ({
        commandId: command(), fiscalYear: 2025, currency: 'BGN', statedIn: 'THOUSANDS', lines: balanced, evidenceReference: 'FILED-2025', ...over,
    });
    const propose = (over: Partial<ProposeErpStatementComparativeInput> = {}) => proposeErpStatementComparative(c.owner, c.bookId, input(over));
    const stored = () => prisma.erpStatementComparative.count({ where: { bookId: c.bookId } });
    beforeAll(async () => { c = await f.company(); });

    it.each<[string, string, string | undefined, ProposeErpStatementComparativeInput['lines']]>([
        ['a line the statements do not have', 'LINE_UNKNOWN', 'BS.Z.9', [{ line: 'BS.Z.9', amount: '1.00' }]],
        ['a total, which is added up and never typed', 'LINE_UNKNOWN', 'BS.ASSETS', [{ line: 'BS.ASSETS', amount: '1.00' }]],
        ['a line typed twice', 'LINE_REPEATED', 'BS.C.I', [...balanced, balanced[1]]],
        ['an amount that is not one', 'AMOUNT_INVALID', 'BS.C.I', [{ line: 'BS.C.I', amount: '1,000' }]],
        ['part of a thousand in statements filed in thousands', 'NOT_WHOLE_THOUSANDS', 'BS.C.I', [{ line: 'BS.C.I', amount: '1000.50' }]],
        ['assets that differ from their funding', 'NOT_BALANCED', undefined, [balanced[0]]],
        ['a result only the income statement shows', 'RESULT_DIFFERS', undefined, [...balanced, { line: 'PL.1', amount: '5000.00' }]],
        ['a cash flow that does not end in the cash held', 'CASH_DIFFERS', undefined, [...balanced, { line: 'CF.A.1', amount: '5000.00' }]],
    ])('refuses %s, and stores nothing', async (_what, problem, line, lines) => {
        expect(await refusalOf(propose({ lines }))).toEqual({ reason: 'ERP_STATEMENT_COMPARATIVE_INVALID', problem, line });
        expect(await stored()).toBe(0);
    });

    it.each<[string, Partial<ProposeErpStatementComparativeInput>]>([['2025 in euro', { currency: 'EUR' }], ['2026 in lev', { fiscalYear: 2026 }]])('refuses statements of %s', async (_what, over) => {
        expect(await refusalOf(propose(over))).toEqual({ reason: 'ERP_FIELD_INVALID', field: 'currency' });
        expect(await stored()).toBe(0);
    });

    it('answers a repeated command with the same record, and refuses it with other figures or from another person', async () => {
        const given = input({ fiscalYear: 2023 });
        const first = await proposeErpStatementComparative(c.owner, c.bookId, given);
        expect(await proposeErpStatementComparative(c.owner, c.bookId, given)).toEqual({ ...first, replayed: true });
        expect(await reasonOf(proposeErpStatementComparative(c.owner, c.bookId, { ...given, evidenceReference: 'OTHER-COPY' }))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(proposeErpStatementComparative(c.clerk, c.bookId, given))).toBe('ERP_COMMAND_REUSED');
        expect(await stored()).toBe(1);
        expect(await auditRows(first.id, 'ERP_STATEMENT_COMPARATIVE_PROPOSED')).toBe(1);
    });

    it('is decided once: the same decision again is the same answer, any other is refused', async () => {
        const { id } = await propose();
        expect(await reasonOf(decideErpStatementComparative(c.owner, c.bookId, id, APPROVE))).toBe('ERP_STATEMENT_COMPARATIVE_SELF_APPROVAL');
        expect(await reasonOf(decideErpStatementComparative(c.controller, c.bookId, id, { ...APPROVE, expectedVersion: 7 }))).toBe('ERP_STALE_VERSION');
        const rejected = await decideErpStatementComparative(c.controller, c.bookId, id, reject('EVIDENCE_MISSING'));
        expect(rejected).toMatchObject({ comparativeStatus: 'REJECTED', closedCode: 'EVIDENCE_MISSING', version: 2, approvedAlone: false, replayed: false });
        expect(await decideErpStatementComparative(c.controller, c.bookId, id, reject('EVIDENCE_MISSING'))).toMatchObject({ version: 2, replayed: true });
        expect(await reasonOf(decideErpStatementComparative(c.controller, c.bookId, id, reject('OTHER')))).toBe('ERP_STATEMENT_COMPARATIVE_DECIDED');
        expect(await reasonOf(decideErpStatementComparative(c.controller, c.bookId, id, { ...APPROVE, expectedVersion: 2 }))).toBe('ERP_STATEMENT_COMPARATIVE_DECIDED');
        expect(await auditRows(id, 'ERP_STATEMENT_COMPARATIVE_REJECTED')).toBe(1);
    });

    it('keeps one approved set a year: a newer approval replaces the older', async () => {
        const [older, newer] = [await propose(), await propose({ evidenceReference: 'FILED-2025-B' })];
        await decideErpStatementComparative(c.controller, c.bookId, older.id, APPROVE);
        await decideErpStatementComparative(c.controller, c.bookId, newer.id, APPROVE);
        const list = await listErpStatementComparatives(c.reader, c.bookId, { fiscalYear: 2025 });
        expect(new Set(list.items.map((i) => i.fiscalYear))).toEqual(new Set([2025]));
        expect(list.items.filter((i) => i.comparativeStatus === 'APPROVED').map((i) => i.id)).toEqual([newer.id]);
        expect(list.items.find((i) => i.id === older.id)).toMatchObject({ comparativeStatus: 'SUPERSEDED', closedCode: 'REPLACED', version: 3 });
        expect(list.can.propose).toBe(false);
    });

    it('offers the decision to another person than the one who entered it', async () => {
        const { id } = await propose({ fiscalYear: 2024 });
        const canOf = async (who: StatementsCompany['owner']) => (await listErpStatementComparatives(who, c.bookId)).items.find((i) => i.id === id)?.can.decide;
        expect([await canOf(c.owner), await canOf(c.controller), await canOf(c.reader)]).toEqual([false, true, false]);
    });

    it.each([['an id longer than any record has', 'x'.repeat(65)], ['a record that does not exist', 'cmissingrecord0000000000']])('finds nothing under %s', async (_what, id) => {
        expect(await reasonOf(decideErpStatementComparative(c.controller, c.bookId, id, APPROVE))).toBe('status-404');
    });
});

describe('what the statements of a year must hold', () => {
    let c: StatementsCompany;
    const input = (over: Partial<ProposeErpReportingProfileInput> = {}): ProposeErpReportingProfileInput => ({
        commandId: command(), fiscalYear: 2026, framework: 'NAS', entitySize: 'SMALL', auditRequired: false, activityStatus: 'ACTIVE', groupPosition: 'NONE',
        components: components(), evidenceReference: 'DMS-1', ...over,
    });
    const propose = (over: Partial<ProposeErpReportingProfileInput> = {}) => proposeErpReportingProfile(c.owner, c.bookId, input(over));
    const stored = () => prisma.erpReportingProfile.count({ where: { bookId: c.bookId } });
    beforeAll(async () => { c = await f.company(); });

    it.each<[string, string, string | undefined, Partial<ProposeErpReportingProfileInput>]>([
        ['a component nobody named', 'COMPONENTS_INCOMPLETE', undefined, { components: components().slice(1) }],
        ['an audit report left out where an audit is required', 'AUDIT_REPORT_NEEDED', 'AUDIT_REPORT', { auditRequired: true }],
        ['notes left out on the ground of a small company', 'OMISSION_NOT_ALLOWED', 'NOTES', { components: components({ AUDIT_REPORT: 'AUDIT_NOT_REQUIRED', NOTES: 'SMALL_ENTERPRISE' }) }],
        ['a component left out without a ground', 'OMISSION_UNEXPLAINED', 'NOTES', { components: components().map((x) => (x.component === 'NOTES' ? { component: 'NOTES', included: false } : x)) }],
    ])('refuses %s, and stores nothing', async (_what, problem, component, over) => {
        expect(await refusalOf(propose(over))).toEqual({ reason: 'ERP_REPORTING_PROFILE_INVALID', problem, component });
        expect(await stored()).toBe(0);
    });

    it('answers a repeated command with the same profile, and refuses it with other facts', async () => {
        const given = input();
        const first = await proposeErpReportingProfile(c.owner, c.bookId, given);
        // The order the components were named in is not a fact.
        expect(await proposeErpReportingProfile(c.owner, c.bookId, { ...given, components: [...given.components].reverse() })).toEqual({ ...first, replayed: true });
        expect(await reasonOf(proposeErpReportingProfile(c.owner, c.bookId, { ...given, entitySize: 'MEDIUM' }))).toBe('ERP_COMMAND_REUSED');
        expect(await stored()).toBe(1);
        expect(await auditRows(first.id, 'ERP_REPORTING_PROFILE_PROPOSED')).toBe(1);
    });

    it('is decided once: the same decision again is the same answer, any other is refused', async () => {
        const { id } = await propose();
        expect(await reasonOf(decideErpReportingProfile(c.controller, c.bookId, id, reject('FACTS_WRONG', 7)))).toBe('ERP_STALE_VERSION');
        const rejected = await decideErpReportingProfile(c.controller, c.bookId, id, reject('FACTS_WRONG'));
        expect(rejected).toMatchObject({ profileStatus: 'REJECTED', closedCode: 'FACTS_WRONG', version: 2, approvedAlone: false, replayed: false });
        expect(await decideErpReportingProfile(c.controller, c.bookId, id, reject('FACTS_WRONG'))).toMatchObject({ version: 2, replayed: true });
        expect(await reasonOf(decideErpReportingProfile(c.controller, c.bookId, id, reject('OTHER')))).toBe('ERP_REPORTING_PROFILE_DECIDED');
        expect(await reasonOf(decideErpReportingProfile(c.controller, c.bookId, id, { ...APPROVE, expectedVersion: 2 }))).toBe('ERP_REPORTING_PROFILE_DECIDED');
        expect(await auditRows(id, 'ERP_REPORTING_PROFILE_REJECTED')).toBe(1);
    });

    it('offers the decision to another person than the one who proposed it, and only while it waits', async () => {
        const { id } = await propose();
        const canOf = async (who: StatementsCompany['owner'], fiscalYear?: number) =>
            (await listErpReportingProfiles(who, c.bookId, { fiscalYear })).items.find((i) => i.id === id)?.can.decide;
        expect([await canOf(c.owner), await canOf(c.controller), await canOf(c.reader)]).toEqual([false, true, false]);
        expect(await canOf(c.controller, 2027)).toBeUndefined();
        await decideErpReportingProfile(c.controller, c.bookId, id, APPROVE);
        expect(await canOf(c.controller)).toBe(false);
    });

    it.each([['an id longer than any record has', 'x'.repeat(65)], ['a record that does not exist', 'cmissingrecord0000000000']])('finds nothing under %s', async (_what, id) => {
        expect(await reasonOf(decideErpReportingProfile(c.controller, c.bookId, id, APPROVE))).toBe('status-404');
    });
});

describe('statements that are not the ones that were prepared', () => {
    let c: StatementsCompany;
    let setId = '';
    beforeAll(async () => {
        c = await f.companyYear();
        await f.profile(c);
        setId = (await prepareErpStatements(c.owner, c.bookId, { commandId: command(), fiscalYear: 2026, basis: 'PROVISIONAL' })).id;
    });

    it('give no file, and nothing says one was given', async () => {
        await readErpStatementFile(c.reader, c.bookId, setId, 'json');
        const { statementsJson } = await prisma.erpStatementSet.findUniqueOrThrow({ where: { id: setId }, select: { statementsJson: true } });
        const stored = statementsJson as unknown as StoredStatements;
        const altered = { ...stored, balanceSheet: stored.balanceSheet.filter((l) => l.line !== 'BS.C.I') } as unknown as Prisma.InputJsonValue;
        // The database refuses this write from anybody; its rules are off for this one transaction.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
            await tx.erpStatementSet.update({ where: { id: setId }, data: { statementsJson: altered } });
        });
        expect(await reasonOf(readErpStatementFile(c.reader, c.bookId, setId, 'json'))).toBe('ERP_STATEMENTS_ALTERED');
        expect(await reasonOf(readErpStatementFile(c.reader, c.bookId, setId, 'csv', 'en'))).toBe('ERP_STATEMENTS_ALTERED');
        expect(await auditRows(setId, 'ERP_STATEMENTS_DOWNLOADED')).toBe(1);
        // A line the stored set does not hold is not found, never shown as nothing.
        expect(await reasonOf(getErpStatementLine(c.reader, c.bookId, setId, 'BS.C.I'))).toBe('status-404');
    });
});
