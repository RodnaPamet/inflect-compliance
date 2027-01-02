/**
 * P18.3: what a year's statements must hold, who signs them, what goes into
 * the publication package, and the request bodies (pure).
 */
import { attachmentProblem, manifestComponents, publicationFactsOf } from '@/lib/erp/statements/publication';
import {
    ATTACHED_COMPONENTS, profileProblem, REPORTING_COMPONENTS, requiredSigners, type OmissionCode, type ProfileComponent, type ProfileFacts, type ReportingComponent,
} from '@/lib/erp/statements/profile';
import {
    ErpPublicationPackageBody, ErpReportingProfileBody, ErpStatementComparativeBody, ErpStatementSetBody, ErpStatementSetDecisionBody, ErpStatementSignatureBody,
} from '@/app-layer/schemas/erp/statements.schemas';

const without = (left: Partial<Record<ReportingComponent, OmissionCode>>): ProfileComponent[] =>
    REPORTING_COMPONENTS.map((component) => (left[component] ? { component, included: false, omissionCode: left[component], omissionBasis: 'BASIS-1' } : { component, included: true }));
const facts = (over: Partial<ProfileFacts>): ProfileFacts => ({ entitySize: 'LARGE', auditRequired: true, activityStatus: 'ACTIVE', components: without({}), ...over });
const HASH = 'a'.repeat(64);

describe('profileProblem', () => {
    it('takes a full set, and an omission the company has a ground for', () => {
        expect(profileProblem(facts({}))).toBeNull();
        expect(profileProblem(facts({ entitySize: 'SMALL', auditRequired: false, components: without({ CASH_FLOW: 'SMALL_ENTERPRISE', AUDIT_REPORT: 'AUDIT_NOT_REQUIRED' }) }))).toBeNull();
    });

    it('refuses an omission without its ground, or on a ground the company lacks', () => {
        const unexplained = without({}).map((c) => (c.component === 'CASH_FLOW' ? { component: c.component, included: false } : c));
        expect(profileProblem(facts({ components: unexplained }))).toEqual({ problem: 'OMISSION_UNEXPLAINED', component: 'CASH_FLOW' });
        expect(profileProblem(facts({ entitySize: 'MEDIUM', components: without({ CASH_FLOW: 'SMALL_ENTERPRISE' }) }))).toEqual({ problem: 'OMISSION_NOT_ALLOWED', component: 'CASH_FLOW' });
        // The two statements themselves are never left out.
        expect(profileProblem(facts({ entitySize: 'MICRO', components: without({ BALANCE_SHEET: 'MICRO_ENTERPRISE' }) }))).toEqual({ problem: 'OMISSION_NOT_ALLOWED', component: 'BALANCE_SHEET' });
        expect(profileProblem(facts({ components: without({ AUDIT_REPORT: 'AUDIT_NOT_REQUIRED' }) }))).toEqual({ problem: 'AUDIT_REPORT_NEEDED', component: 'AUDIT_REPORT' });
        expect(profileProblem(facts({ components: without({}).slice(1) }))).toEqual({ problem: 'COMPONENTS_INCOMPLETE' });
    });

    it('asks for the auditor only where an audit is required', () => {
        expect(requiredSigners(true)).toEqual(['PREPARER', 'MANAGER', 'AUDITOR']);
        expect(requiredSigners(false)).toEqual(['PREPARER', 'MANAGER']);
    });
});

describe('the publication package', () => {
    const at = (component: 'NOTES' | 'ACTIVITY_REPORT' | 'AUDIT_REPORT') => ({ component, evidenceReference: `DMS-${component}`, sha256: HASH });

    it('names what is missing and what the profile leaves out', () => {
        const components = without({ AUDIT_REPORT: 'AUDIT_NOT_REQUIRED' });
        expect(attachmentProblem(components, [at('NOTES')], ATTACHED_COMPONENTS)).toEqual({ missing: ['ACTIVITY_REPORT'], unexpected: [] });
        expect(attachmentProblem(components, [at('NOTES'), at('ACTIVITY_REPORT'), at('AUDIT_REPORT')], ATTACHED_COMPONENTS)).toEqual({ missing: [], unexpected: ['AUDIT_REPORT'] });
        expect(attachmentProblem(components, [at('NOTES'), at('ACTIVITY_REPORT')], ATTACHED_COMPONENTS)).toBeNull();
        const listed = manifestComponents(components, [at('NOTES'), at('ACTIVITY_REPORT')]);
        expect(listed.map((c) => [c.component, c.source])).toEqual([
            ['BALANCE_SHEET', 'STATEMENT_SET'], ['INCOME_STATEMENT', 'STATEMENT_SET'], ['CASH_FLOW', 'STATEMENT_SET'], ['EQUITY_CHANGES', 'STATEMENT_SET'],
            ['NOTES', 'ATTACHMENT'], ['ACTIVITY_REPORT', 'ATTACHMENT'], ['AUDIT_REPORT', 'OMITTED'],
        ]);
    });

    it('does not claim a deadline it does not know', () => {
        expect(publicationFactsOf(2025)).toEqual({ fiscalYear: 2025, channel: 'REGISTRY_AGENCY_G2', deadline: '2026-09-30', status: 'TO_BE_CONFIRMED' });
        expect(publicationFactsOf(2026)).toEqual({ fiscalYear: 2026, channel: 'SINGLE_ENTRY_POINT', deadline: '2027-09-30', status: 'TO_BE_CONFIRMED' });
        expect(publicationFactsOf(2031)).toBeNull();
    });
});

describe('request bodies', () => {
    const ok = (r: { success: boolean }) => r.success;

    it('are strict: a status, a signer\'s name or a credential is refused', () => {
        const set = { commandId: 'command-1', fiscalYear: 2026, basis: 'FINAL' };
        expect(ok(ErpStatementSetBody.safeParse(set))).toBe(true);
        expect(ok(ErpStatementSetBody.safeParse({ ...set, setStatus: 'APPROVED' }))).toBe(false);
        const signature = { signerRole: 'MANAGER', contentHash: HASH, signedOn: '2027-03-01', evidenceReference: 'DMS-1', evidenceSha256: HASH };
        expect(ok(ErpStatementSignatureBody.safeParse(signature))).toBe(true);
        expect(ok(ErpStatementSignatureBody.safeParse({ ...signature, signerName: 'A Person' }))).toBe(false);
        expect(ok(ErpStatementSignatureBody.safeParse({ ...signature, pin: '1234' }))).toBe(false);
        expect(ok(ErpStatementSetDecisionBody.safeParse({ expectedVersion: 2, decision: 'RETURN' }))).toBe(false);
        expect(ok(ErpStatementSetDecisionBody.safeParse({ expectedVersion: 2, decision: 'RETURN', code: 'FIGURES_WRONG' }))).toBe(true);
    });

    it('take amounts as decimal text and hashes in full', () => {
        const figures = { commandId: 'command-1', fiscalYear: 2025, currency: 'BGN', statedIn: 'EXACT', lines: [{ line: 'BS.C.I', amount: '10.00' }], evidenceReference: 'DMS-2' };
        expect(ok(ErpStatementComparativeBody.safeParse(figures))).toBe(true);
        expect(ok(ErpStatementComparativeBody.safeParse({ ...figures, lines: [{ line: 'BS.C.I', amount: 10 }] }))).toBe(false);
        const pack = {
            commandId: 'command-1', setId: 'set-1', adoption: { evidenceReference: 'A', sha256: HASH, adoptedOn: '2027-06-30' }, representative: { evidenceReference: 'R', sha256: HASH }, attachments: [],
        };
        expect(ok(ErpPublicationPackageBody.safeParse(pack))).toBe(true);
        expect(ok(ErpPublicationPackageBody.safeParse({ ...pack, representative: { evidenceReference: 'R', sha256: 'abc' } }))).toBe(false);
        expect(ok(ErpReportingProfileBody.safeParse({ commandId: 'command-1', fiscalYear: 2026 }))).toBe(false);
    });
});
