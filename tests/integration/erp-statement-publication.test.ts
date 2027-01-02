/**
 * P18.3 — WHAT A YEAR'S STATEMENTS NEED AROUND THEM (Inflect Business),
 * against the real database with row-level security live: the approved
 * reporting profile, the prior year typed from the filed statements in levs,
 * the correction of a reopened year, the signatures of one exact set, and the
 * publication package, which nothing unsigned and nothing superseded reaches.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { command, components, line, sha, statementsFixture, type StatementsCompany } from '../helpers/erp-statements-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { invalidateStatementsInTx } from '@/app-layer/usecases/erp/statements/invalidate';
import { approveErpStatements, getErpStatements, prepareErpStatements, submitErpStatements } from '@/app-layer/usecases/erp/statements/sets';
import { decideErpReportingProfile, listErpReportingProfiles, proposeErpReportingProfile } from '@/app-layer/usecases/erp/statements/profiles';
import { decideErpStatementComparative, listErpStatementComparatives, proposeErpStatementComparative } from '@/app-layer/usecases/erp/statements/comparatives';
import { getErpStatementSigners, recordErpStatementSignature } from '@/app-layer/usecases/erp/statements/signatures';
import {
    getErpPublicationPackage, listErpPublicationPackages, prepareErpPublicationPackage, recordErpPublicationFiled, withdrawErpPublicationPackage,
} from '@/app-layer/usecases/erp/statements/publication';
import type { SignerRole } from '@/lib/erp/statements/profile';

/** The publication brake, held by a test; the others leave it released. */
let publicationActive = true;
jest.mock('@/lib/erp/statements/publication-brake', () => ({ get ERP_PUBLICATION_ACTIVE() { return publicationActive; } }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpfp', { explicitT1: true });
const f = statementsFixture(prisma, w);

beforeAll(() => w.setUp());
afterAll(async () => {
    await f.tearDown();
    await prisma.$disconnect();
});

const final = () => ({ commandId: command(), fiscalYear: 2026, basis: 'FINAL' as const });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());
const sign = (c: StatementsCompany, set: { id: string; contentHash: string }, signerRole: SignerRole) => recordErpStatementSignature(c.owner, c.bookId, set.id, {
    signerRole, contentHash: set.contentHash, signedOn: today(), evidenceReference: `DMS-SIGN-${signerRole}`, evidenceSha256: sha(signerRole),
});
const publication = (setId: string) => ({
    commandId: command(), setId, route: 'ATTACHED' as const, adoption: { evidenceReference: 'DMS-ADOPT-1', sha256: sha('adoption'), adoptedOn: today() },
    representative: { evidenceReference: 'DMS-POWER-1', sha256: sha('power') },
    attachments: [
        { component: 'NOTES' as const, evidenceReference: 'DMS-NOTES-1', sha256: sha('notes') },
        { component: 'ACTIVITY_REPORT' as const, evidenceReference: 'DMS-REPORT-1', sha256: sha('report') },
    ],
});
async function closedYear() {
    const c = await f.companyYear();
    await f.closeYear(c);
    return c;
}

describe('ERP statements: profile, comparatives, signatures, publication (P18.3)', () => {
    it('takes a reporting profile from two people and keeps the replaced one', async () => {
        const c = await f.company();
        const facts = {
            commandId: command(), fiscalYear: 2026, framework: 'NAS' as const, entitySize: 'SMALL' as const, auditRequired: false, activityStatus: 'ACTIVE' as const, groupPosition: 'NONE' as const,
            components: components(), evidenceReference: 'DMS-PROFILE-1',
        };
        const p = await proposeErpReportingProfile(c.clerk, c.bookId, facts);
        expect((await proposeErpReportingProfile(c.clerk, c.bookId, facts)).replayed).toBe(true);
        expect(await reasonOf(proposeErpReportingProfile(c.clerk, c.bookId, { ...facts, entitySize: 'MICRO' }))).toBe('ERP_COMMAND_REUSED');
        // An audited company cannot leave its audit report out.
        expect(await reasonOf(proposeErpReportingProfile(c.owner, c.bookId, { ...facts, commandId: command(), auditRequired: true }))).toBe('ERP_REPORTING_PROFILE_INVALID');
        expect(await reasonOf(decideErpReportingProfile(c.clerk, c.bookId, p.id, { expectedVersion: 1, decision: 'APPROVE' }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await reasonOf(decideErpReportingProfile(c.controller, c.bookId, p.id, { expectedVersion: 7, decision: 'APPROVE' }))).toBe('ERP_STALE_VERSION');
        await decideErpReportingProfile(c.controller, c.bookId, p.id, { expectedVersion: 1, decision: 'APPROVE' });
        const mine = await proposeErpReportingProfile(c.controller, c.bookId, { ...facts, commandId: command(), entitySize: 'MICRO' });
        expect(await reasonOf(decideErpReportingProfile(c.controller, c.bookId, mine.id, { expectedVersion: 1, decision: 'APPROVE' }))).toBe('ERP_REPORTING_PROFILE_SELF_APPROVAL');
        await decideErpReportingProfile(c.owner, c.bookId, mine.id, { expectedVersion: 1, decision: 'APPROVE' });
        const listed = await listErpReportingProfiles(c.reader, c.bookId, { fiscalYear: 2026 });
        expect(listed.items.map((i) => [i.id, i.profileStatus])).toEqual([[mine.id, 'APPROVED'], [p.id, 'SUPERSEDED']]);
        expect(await reasonOf(decideErpReportingProfile(await w.ctxOf(w.T2, 'owner2'), c.bookId, mine.id, { expectedVersion: 2, decision: 'APPROVE' }))).toBe('status-404');
        await expect(prisma.erpReportingProfile.updateMany({ where: { id: mine.id }, data: { entitySize: 'LARGE', version: 3 } })).rejects.toThrow('ERP_REPORTING_PROFILE_FROZEN');
    });

    it('refuses statements under international standards by name', async () => {
        const c = await closedYear();
        await f.profile(c, { framework: 'IFRS' });
        expect(await reasonOf(prepareErpStatements(c.owner, c.bookId, final()))).toBe('ERP_STATEMENT_FRAMEWORK_UNSUPPORTED');
    });

    it('carries the prior year from its filed statements in levs, converted at the full rate, and ties the opening to it', async () => {
        const c = await f.company({ opening: [line('503', 'DEBIT', '511.29'), line('101', 'CREDIT', '511.29')] });
        await c.post('2026-05-05', [line('503', 'DEBIT', '88.71'), line('702', 'CREDIT', '88.71')]);
        await f.closeYear(c);
        await f.profile(c);
        const without = await prepareErpStatements(c.owner, c.bookId, final());
        expect(without.checks.filter((k) => !k.passes)).toEqual([{ check: 'OPENING_TRACE', passes: false, about: ['NO_PRIOR_YEAR'] }]);
        expect(await reasonOf(submitErpStatements(c.owner, c.bookId, without.id, { expectedVersion: 1 }))).toBe('ERP_STATEMENTS_BLOCKED');

        const typed = {
            commandId: command(), fiscalYear: 2025, currency: 'BGN' as const, statedIn: 'EXACT' as const, evidenceReference: 'DMS-FS-2025',
            lines: [{ line: 'BS.B.IV.2', amount: '1000.00' }, { line: 'BS.C.I', amount: '1000.00' }],
        };
        expect(await reasonOf(proposeErpStatementComparative(c.owner, c.bookId, { ...typed, commandId: command(), currency: 'EUR' }))).toBe('ERP_FIELD_INVALID')
        // A filed balance sheet that does not balance is a typing mistake, not a comparative.
        expect(await reasonOf(proposeErpStatementComparative(c.owner, c.bookId, { ...typed, commandId: command(), lines: [typed.lines[0], { line: 'BS.C.I', amount: '999.00' }] }))).toBe('ERP_STATEMENT_COMPARATIVE_INVALID');
        const filed = await proposeErpStatementComparative(c.owner, c.bookId, typed);
        expect(await reasonOf(decideErpStatementComparative(c.owner, c.bookId, filed.id, { expectedVersion: 1, decision: 'APPROVE' }))).toBe('ERP_STATEMENT_COMPARATIVE_SELF_APPROVAL');
        await decideErpStatementComparative(c.controller, c.bookId, filed.id, { expectedVersion: 1, decision: 'APPROVE' });
        expect((await listErpStatementComparatives(c.reader, c.bookId)).items.map((i) => i.comparativeStatus)).toEqual(['APPROVED']);

        const set = await prepareErpStatements(c.owner, c.bookId, final());
        expect(set.checks.filter((k) => !k.passes)).toEqual([]);
        // 1,000.00 levs divided by 1.95583 is 511.29 euro; the filed amount stays as filed.
        expect(set.bridge).toContainEqual(expect.objectContaining({ line: 'BS.B.IV.2', filedMinor: '100000', convertedMinor: '51129' }));
        await expect(prisma.erpStatementComparative.updateMany({ where: { id: filed.id }, data: { linesJson: [], version: 3 } })).rejects.toThrow('ERP_STATEMENT_COMPARATIVE_FROZEN');
    });

    it('reads the prior year from its own approved statements, and stops while that year is to be corrected', async () => {
        const c = await closedYear();
        await f.profile(c);
        const prior = await f.approved(c);
        for (let m = 1; m <= 12; m += 1) await openErpFiscalPeriod(c.owner, c.bookId, { periodCode: `2027-${String(m).padStart(2, '0')}` });
        await c.post('2027-02-10', [line('452', 'DEBIT', '40.00'), line('503', 'CREDIT', '40.00')]);
        await c.post('2027-04-10', [line('503', 'DEBIT', '70.00'), line('702', 'CREDIT', '70.00')]);
        await f.closeYear(c);
        await f.profile(c, { fiscalYear: 2027 });
        const next = { ...final(), fiscalYear: 2027 };
        const set = await prepareErpStatements(c.owner, c.bookId, next);
        expect(set.checks.filter((k) => !k.passes)).toEqual([]);
        const read = (code: string) => [...set.statements.balanceSheet, ...set.statements.incomeStatement, ...set.statements.cashFlow].find((l) => l.line === code);
        // The opening is last year's closing; the tax paid is this year's outflow; no transfer yet, so the result has its own row.
        expect(['BS.ASSETS', 'PL.RESULT', 'CF.OPENING', 'CF.CLOSING'].map((l) => read(l)?.minor)).toEqual(['143000', '7000', '100000', '103000']);
        expect(JSON.stringify(set.comparatives)).toContain(prior.id);
        await f.reopenMonth(c, '2026-06');
        await runInTenantContext(c.owner, (db) => invalidateStatementsInTx(db, c.owner, c.bookId, { periodCode: '2026-06', why: 'PERIOD_REOPENED' }));
        const waiting = await prepareErpStatements(c.owner, c.bookId, { ...next, commandId: command() });
        expect(waiting.checks.filter((k) => !k.passes).map((k) => k.check)).toEqual(['PRIOR_YEAR']);
    });

    it('marks a reopened year, and the corrected set supersedes the approved one it keeps', async () => {
        const c = await closedYear();
        await f.profile(c);
        const first = await f.approved(c);
        await f.reopenMonth(c, '2026-06');
        const told = () => runInTenantContext(c.owner, (db) => invalidateStatementsInTx(db, c.owner, c.bookId, { periodCode: '2026-06', why: 'PERIOD_REOPENED' }));
        expect(await told()).toEqual({ invalidated: [], toCorrect: [first.id] });
        const marked = await getErpStatements(c.reader, c.bookId, first.id);
        expect([marked.setStatus, marked.correctionRequiredAt !== null]).toEqual(['APPROVED', true]);
        expect(await reasonOf(sign(c, first, 'PREPARER'))).toBe('ERP_STATEMENTS_TO_CORRECT');

        await c.post('2026-06-20', [line('503', 'DEBIT', '10.00'), line('702', 'CREDIT', '10.00')]);
        await f.closeYear(c);
        const draft = await prepareErpStatements(c.owner, c.bookId, final());
        expect([draft.revision, draft.priorSetId]).toEqual([2, first.id]);
        expect(draft.differences).toContainEqual({ line: 'PL.RESULT', priorMinor: '36000', minor: '37000', changeMinor: '1000' });
        await submitErpStatements(c.owner, c.bookId, draft.id, { expectedVersion: 1 });
        await approveErpStatements(c.controller, c.bookId, draft.id, { expectedVersion: 2 });
        const kept = await getErpStatements(c.reader, c.bookId, first.id);
        expect(kept).toEqual(expect.objectContaining({ setStatus: 'SUPERSEDED', contentHash: first.contentHash, integrity: 'VERIFIED' }));
        // A draft made before a month is opened again is not to be approved.
        await f.reopenMonth(c, '2026-06');
        await c.post('2026-06-21', [line('503', 'DEBIT', '1.00'), line('702', 'CREDIT', '1.00')]);
        await f.closeYear(c);
        const third = await prepareErpStatements(c.owner, c.bookId, final());
        await f.reopenMonth(c, '2026-06');
        expect((await told()).invalidated).toEqual([third.id]);
        expect(await reasonOf(submitErpStatements(c.owner, c.bookId, third.id, { expectedVersion: 2 }))).toBe('ERP_STATEMENTS_STATE');
    });

    it('signs one exact set, and publishes only once every signature and attachment is there', async () => {
        const c = await closedYear();
        await f.profile(c);
        const draft = await prepareErpStatements(c.owner, c.bookId, final());
        expect(await reasonOf(sign(c, draft, 'PREPARER'))).toBe('ERP_STATEMENTS_NOT_FINAL');
        await submitErpStatements(c.owner, c.bookId, draft.id, { expectedVersion: 1 });
        const set = await approveErpStatements(c.controller, c.bookId, draft.id, { expectedVersion: 2 });

        expect((await getErpStatementSigners(c.reader, c.bookId, set.id)).signers.map((s) => s.signerRole)).toEqual(['PREPARER', 'MANAGER']);
        expect(await reasonOf(sign(c, { id: set.id, contentHash: sha('another') }, 'PREPARER'))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(sign(c, set, 'AUDITOR'))).toBe('ERP_STATEMENT_SIGNER_NOT_REQUIRED');
        await sign(c, set, 'PREPARER');
        expect((await sign(c, set, 'PREPARER')).replayed).toBe(true);
        expect(await reasonOf(recordErpStatementSignature(c.controller, c.bookId, set.id, { signerRole: 'PREPARER', contentHash: set.contentHash, signedOn: today(), evidenceReference: 'DMS-OTHER', evidenceSha256: sha('other') }))).toBe('ERP_STATEMENT_ALREADY_SIGNED');

        const input = publication(set.id);
        expect(await reasonOf(prepareErpPublicationPackage(c.owner, c.bookId, input))).toBe('ERP_PUBLICATION_UNSIGNED');
        await sign(c, set, 'MANAGER');
        expect((await getErpStatementSigners(c.reader, c.bookId, set.id)).complete).toBe(true);
        expect(await reasonOf(prepareErpPublicationPackage(c.owner, c.bookId, { ...input, attachments: input.attachments.slice(1) }))).toBe('ERP_PUBLICATION_ATTACHMENTS');
        expect(await reasonOf(prepareErpPublicationPackage(c.reader, c.bookId, input))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        publicationActive = false;
        try {
            expect(await reasonOf(prepareErpPublicationPackage(c.owner, c.bookId, input))).toBe('ERP_PUBLICATION_PAUSED');
        } finally {
            publicationActive = true;
        }

        // Two people at once make one package.
        const race = await Promise.all([reasonOf(prepareErpPublicationPackage(c.owner, c.bookId, input)), reasonOf(prepareErpPublicationPackage(c.controller, c.bookId, publication(set.id)))]);
        expect([...race].sort()).toEqual(['ERP_PUBLICATION_EXISTS', 'resolved']);
        const [row] = (await listErpPublicationPackages(c.reader, c.bookId, { fiscalYear: 2026 })).items;
        const pack = await getErpPublicationPackage(c.owner, c.bookId, row.id);
        expect(pack).toEqual(expect.objectContaining({ packageNo: 1, packageStatus: 'PREPARED', integrity: 'VERIFIED', can: { recordFiled: true, withdraw: true } }));
        expect(pack.manifest.statements).toEqual(expect.objectContaining({ setId: set.id, contentHash: set.contentHash }));
        expect(pack.manifest.signatures.map((s) => s.signerRole).sort()).toEqual(['MANAGER', 'PREPARER']);

        // A person files it and records the number; a bookkeeper may not.
        const filed = { expectedVersion: 1, externalReference: '20270315100000', filedOn: today() };
        expect(await reasonOf(recordErpPublicationFiled(c.clerk, c.bookId, row.id, filed))).toBe('ERP_FILINGS_MANAGE_REQUIRED');
        expect(await reasonOf(recordErpPublicationFiled(c.owner, c.bookId, row.id, { ...filed, filedOn: '2030-01-01' }))).not.toBe('resolved');
        expect((await recordErpPublicationFiled(c.owner, c.bookId, row.id, filed)).packageStatus).toBe('FILED');
        expect((await recordErpPublicationFiled(c.owner, c.bookId, row.id, filed)).replayed).toBe(true);
        expect(await reasonOf(withdrawErpPublicationPackage(c.owner, c.bookId, row.id, { expectedVersion: 2, code: 'OTHER' }))).toBe('ERP_PUBLICATION_STATE');
        expect(await reasonOf(getErpPublicationPackage(await w.ctxOf(w.T2, 'owner2'), c.bookId, row.id))).toBe('status-404');
    });

    it('replays a package, takes a new one after a withdrawal, and asks an audited company for its auditor', async () => {
        const c = await closedYear();
        await f.profile(c, { auditRequired: true, components: components({}) });
        const set = await f.approved(c);
        await sign(c, set, 'PREPARER');
        await sign(c, set, 'MANAGER');
        const base = publication(set.id);
        const input = { ...base, attachments: [...base.attachments, { component: 'AUDIT_REPORT' as const, evidenceReference: 'DMS-AUDIT-1', sha256: sha('audit') }] };
        expect(await reasonOf(prepareErpPublicationPackage(c.owner, c.bookId, input))).toBe('ERP_PUBLICATION_UNSIGNED');
        await sign(c, set, 'AUDITOR');
        const one = await prepareErpPublicationPackage(c.owner, c.bookId, input);
        expect(await prepareErpPublicationPackage(c.owner, c.bookId, input)).toEqual(expect.objectContaining({ id: one.id, replayed: true }));
        expect(await reasonOf(prepareErpPublicationPackage(c.owner, c.bookId, { ...input, representative: { evidenceReference: 'DMS-POWER-2', sha256: sha('power') } }))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(withdrawErpPublicationPackage(c.owner, c.bookId, one.id, { expectedVersion: 5, code: 'ATTACHMENT_WRONG' }))).toBe('ERP_STALE_VERSION');
        await withdrawErpPublicationPackage(c.owner, c.bookId, one.id, { expectedVersion: 1, code: 'ATTACHMENT_WRONG' });
        expect((await prepareErpPublicationPackage(c.owner, c.bookId, { ...input, commandId: command() })).packageNo).toBe(2);
    });

    it('is held by the database: unsigned packages, other hashes, rewritten evidence', async () => {
        const c = await closedYear();
        await f.profile(c);
        const set = await f.approved(c);
        const signature = (over: Record<string, unknown>) => prisma.erpStatementSignature.create({
            data: { tenantId: w.T1, setId: set.id, signerRole: 'PREPARER', setContentHash: set.contentHash, signedOn: new Date(`${today()}T00:00:00Z`), evidenceReference: 'X-1', evidenceSha256: sha('x'), recordedByUserId: w.user.owner, ...over },
        });
        await expect(signature({ setContentHash: sha('other') })).rejects.toThrow('ERP_STATEMENT_SIGNATURE_HASH');
        const pack = (setId: string) => prisma.erpPublicationPackage.create({
            data: { tenantId: w.T1, bookId: c.bookId, fiscalYear: 2026, setId, packageNo: 1, manifestJson: {}, manifestHash: sha('m'), preparedByUserId: w.user.owner, commandId: command(), commandHash: sha('c') },
        });
        await expect(pack(set.id)).rejects.toThrow('ERP_PUBLICATION_PACKAGE_UNSIGNED');
        const signed = await signature({});
        await expect(prisma.erpStatementSignature.updateMany({ where: { id: signed.id }, data: { evidenceReference: 'X-2' } })).rejects.toThrow('ERP_STATEMENT_SIGNATURE_WRITTEN_ONCE');
        await sign(c, set, 'MANAGER');
        const made = await prepareErpPublicationPackage(c.owner, c.bookId, publication(set.id));
        await expect(prisma.erpPublicationPackage.updateMany({ where: { id: made.id }, data: { manifestHash: sha('n'), version: 2 } })).rejects.toThrow('ERP_PUBLICATION_PACKAGE_FROZEN');
        await expect(prisma.erpPublicationPackage.updateMany({ where: { id: made.id }, data: { packageStatus: 'WITHDRAWN', closedCode: 'OTHER', closedByUserId: w.user.owner, closedAt: new Date() } })).rejects.toThrow('ERP_PUBLICATION_PACKAGE_VERSION');
    });
});
