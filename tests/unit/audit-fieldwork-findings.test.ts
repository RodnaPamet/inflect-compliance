/**
 * #6035 — raising a finding through audit fieldwork.
 *
 *   • creating a finding takes `findings.create` and the role-tier write OR
 *     the `audits.fieldwork` key: the Auditor (rung 2) raises findings, a
 *     Reader does not, and a custom role withholding `findings.create` is
 *     refused whatever its base;
 *   • an auditor raising a finding through fieldwork alone leaves the client's
 *     fields (assignee, owner, due date, root cause, corrective action) to the
 *     client: setting one is a 403 naming the fields. A role with the write
 *     sets them as before;
 *   • the floor predicate is `canWrite || (canRead && audits.fieldwork)`.
 */
import {
    CLIENT_FINDING_FIELDS,
    assertCanCreateFinding,
    assertFieldworkFindingLeavesClientFields,
} from '@/app-layer/policies/finding.policies';
import { mayDoAuditFieldwork } from '@/lib/audit-fieldwork';
import { makeRequestContext } from '../helpers/make-context';

type Ctx = ReturnType<typeof makeRequestContext>;

function withKeys(role: Parameters<typeof makeRequestContext>[0], keys: { create?: boolean; fieldwork?: boolean }): Ctx {
    const ctx = makeRequestContext(role);
    const app = ctx.appPermissions!;
    return makeRequestContext(role, {
        appPermissions: {
            ...app,
            findings: { ...app.findings, ...(keys.create === undefined ? {} : { create: keys.create }) },
            audits: { ...app.audits, ...(keys.fieldwork === undefined ? {} : { fieldwork: keys.fieldwork }) },
        },
    });
}

describe('who may create a finding', () => {
    it.each(['OWNER', 'ADMIN', 'EDITOR', 'AUDITOR'] as const)('%s may', (role) => {
        expect(() => assertCanCreateFinding(makeRequestContext(role))).not.toThrow();
    });

    it.each(['READER', 'AI_ADMIN'] as const)('%s may not', (role) => {
        expect(() => assertCanCreateFinding(makeRequestContext(role))).toThrow(/permission to create findings/);
    });

    it('a custom role withholding findings.create is refused, on a write-capable base and on the Auditor’s', () => {
        expect(() => assertCanCreateFinding(withKeys('ADMIN', { create: false }))).toThrow();
        expect(() => assertCanCreateFinding(withKeys('AUDITOR', { create: false }))).toThrow();
    });

    it('an Auditor-based role without the fieldwork key is refused: rung 2 alone does not write', () => {
        expect(() => assertCanCreateFinding(withKeys('AUDITOR', { fieldwork: false }))).toThrow();
    });
});

describe('the client’s finding fields', () => {
    it('an Auditor setting any of them is refused, naming every one it set', () => {
        try {
            assertFieldworkFindingLeavesClientFields(makeRequestContext('AUDITOR'), {
                assigneeUserId: 'u-1',
                dueDate: '2026-12-31',
                rootCause: 'no review',
                owner: null,
                correctiveAction: '',
            });
            throw new Error('expected a refusal');
        } catch (err) {
            expect((err as { status?: number }).status).toBe(403);
            expect((err as { details?: unknown }).details).toEqual({
                reason: 'FIELDWORK_FINDING_SETS_CLIENT_FIELDS',
                fields: ['assigneeUserId', 'dueDate', 'rootCause'],
            });
        }
    });

    it('an Auditor describing a finding without them passes', () => {
        expect(() => assertFieldworkFindingLeavesClientFields(makeRequestContext('AUDITOR'), {})).not.toThrow();
    });

    it('a role with the write sets them as before', () => {
        const all = Object.fromEntries(CLIENT_FINDING_FIELDS.map((f) => [f, 'x']));
        expect(() => assertFieldworkFindingLeavesClientFields(makeRequestContext('EDITOR'), all)).not.toThrow();
    });
});

describe('the fieldwork floor', () => {
    it('is canWrite, or canRead and the fieldwork key', () => {
        expect(mayDoAuditFieldwork(makeRequestContext('EDITOR'))).toBe(true);
        expect(mayDoAuditFieldwork(makeRequestContext('AUDITOR'))).toBe(true);
        expect(mayDoAuditFieldwork(makeRequestContext('READER'))).toBe(false);
        expect(mayDoAuditFieldwork(makeRequestContext('AI_ADMIN'))).toBe(false);
        expect(mayDoAuditFieldwork(withKeys('AUDITOR', { fieldwork: false }))).toBe(false);
        expect(mayDoAuditFieldwork({ permissions: { canRead: false, canWrite: false }, appPermissions: makeRequestContext('AUDITOR').appPermissions })).toBe(false);
    });
});
