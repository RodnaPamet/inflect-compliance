/**
 * CRM quote approval (Inflect Business P06.2): the pure rules and the route.
 * The decisions themselves (state, hash, expiry, races, the database's own
 * refusals) are proved against the database in
 * `tests/integration/crm-quote-decisions.test.ts`; this file proves:
 *
 *   • a discount needs approval only ABOVE the workspace's limit, never at it,
 *     and a line of its own only while the workspace asks it;
 *   • an acceptance time is refused ahead of now, before the revision and
 *     after its last valid day, and admitted at the skew's edge;
 *   • the closed vocabularies match the database's enums;
 *   • an approval is refused to a key, to a caller without
 *     `crm.quotes_approve`, to the revision's author and to the deal's owner;
 *   • the route admits a CRM reader, takes its command id from the body or
 *     the header, answers 201 or 200 for a replay, and refuses a body naming
 *     anything it does not take.
 */
import { strictMock } from '../../helpers/strict-mock';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getTenantCtxMock = jest.fn<any, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntryOrQueue: jest.fn(async () => ({ recorded: 'chain' as const, auditId: 'audit-x' })),
        appendAuditEntry: jest.fn(async () => ({ id: 'audit-x', entryHash: 'hash-x', previousHash: null })),
    }),
);

const calls: unknown[][] = [];
jest.mock('@/app-layer/usecases/crm/quote-decisions', () => ({
    decideCrmQuoteRevision: jest.fn(async (...args: unknown[]) => {
        calls.push(args);
        const input = args[2] as { commandId: string };
        return { revision: { id: 'rev-1' }, panel: {}, decision: { id: 'dec-1' }, replayed: input.commandId === 'seen-before-1' };
    }),
}));

import { NextRequest } from 'next/server';
import { CrmQuoteAcceptanceMethod, CrmQuoteDecisionAction } from '@prisma/client';
import { getPermissionsForRole } from '@/lib/permissions';
import {
    acceptanceTimeRefusal,
    DEFAULT_QUOTE_APPROVAL_POLICY,
    QUOTE_ACCEPTANCE_CLOCK_SKEW_MS,
    QUOTE_ACCEPTANCE_METHODS,
    QUOTE_DECISION_ACTIONS,
    QUOTE_DECISION_FROM,
    quoteApprovalRequirement,
} from '@/lib/crm/quote-approval';
import { quoteApprovalRefusal } from '@/app-layer/usecases/crm/policy';
import * as decisions from '@/app/api/t/[tenantSlug]/crm/quote-revisions/[revisionId]/decisions/route';
import { makeRequestContext } from '../../helpers/make-context';

const HASH = 'a'.repeat(64);

describe('when a revision needs an approval', () => {
    const policy = { approvalDiscountBp: 1000, approvalForCustomLines: true };

    it('needs none within the limits', () => {
        expect(quoteApprovalRequirement({ maxDiscountBp: 0, customLineCount: 0 }, policy)).toEqual({ required: false, reasons: [] });
    });

    it('needs none for a discount exactly at the limit, and one a basis point above it', () => {
        expect(quoteApprovalRequirement({ maxDiscountBp: 1000, customLineCount: 0 }, policy).required).toBe(false);
        expect(quoteApprovalRequirement({ maxDiscountBp: 1001, customLineCount: 0 }, policy))
            .toEqual({ required: true, reasons: ['DISCOUNT_ABOVE_LIMIT'] });
    });

    it('needs one for a line of its own only while the workspace asks it', () => {
        expect(quoteApprovalRequirement({ maxDiscountBp: 0, customLineCount: 1 }, policy))
            .toEqual({ required: true, reasons: ['CUSTOM_LINES'] });
        expect(quoteApprovalRequirement({ maxDiscountBp: 0, customLineCount: 1 }, { ...policy, approvalForCustomLines: false }).required)
            .toBe(false);
    });

    it('names every reason that holds, in a fixed order', () => {
        expect(quoteApprovalRequirement({ maxDiscountBp: 2500, customLineCount: 2 }, policy).reasons)
            .toEqual(['DISCOUNT_ABOVE_LIMIT', 'CUSTOM_LINES']);
    });

    it('defaults to 10% and to asking for lines of their own, as the database does', () => {
        expect(DEFAULT_QUOTE_APPROVAL_POLICY).toEqual({ approvalDiscountBp: 1000, approvalForCustomLines: true });
    });

    it('a zero limit makes every discount need an approval, and no discount none', () => {
        const zero = { approvalDiscountBp: 0, approvalForCustomLines: false };
        expect(quoteApprovalRequirement({ maxDiscountBp: 1, customLineCount: 0 }, zero).required).toBe(true);
        expect(quoteApprovalRequirement({ maxDiscountBp: 0, customLineCount: 0 }, zero).required).toBe(false);
    });
});

describe('an acceptance time', () => {
    const now = new Date('2026-12-14T12:00:00Z');
    const revision = { createdAt: new Date('2026-12-10T09:00:00Z'), validUntil: new Date('2026-12-20T00:00:00Z') };

    it('stands when it falls between the revision and now', () => {
        expect(acceptanceTimeRefusal(new Date('2026-12-14T11:00:00Z'), revision, now)).toBeNull();
    });

    it('is refused ahead of now beyond the skew, and admitted at its edge', () => {
        expect(acceptanceTimeRefusal(new Date(now.getTime() + QUOTE_ACCEPTANCE_CLOCK_SKEW_MS), revision, now)).toBeNull();
        expect(acceptanceTimeRefusal(new Date(now.getTime() + QUOTE_ACCEPTANCE_CLOCK_SKEW_MS + 1), revision, now)).toBe('IN_FUTURE');
    });

    it('is refused before the revision was written', () => {
        expect(acceptanceTimeRefusal(new Date('2026-12-09T09:00:00Z'), revision, now)).toBe('BEFORE_REVISION');
    });

    it('is admitted on the last valid day and refused the day after', () => {
        const later = new Date('2026-12-25T00:00:00Z');
        expect(acceptanceTimeRefusal(new Date('2026-12-20T23:59:59Z'), revision, later)).toBeNull();
        expect(acceptanceTimeRefusal(new Date('2026-12-21T00:00:00Z'), revision, later)).toBe('AFTER_VALIDITY');
    });
});

describe('the closed vocabularies', () => {
    it('acceptance methods are the database enum', () => {
        expect([...QUOTE_ACCEPTANCE_METHODS].sort()).toEqual(Object.values(CrmQuoteAcceptanceMethod).sort());
    });

    it('a caller asks for every decision but EXPIRE, which is the server\'s own', () => {
        expect([...QUOTE_DECISION_ACTIONS, 'EXPIRE'].sort()).toEqual(Object.values(CrmQuoteDecisionAction).sort());
        expect(Object.keys(QUOTE_DECISION_FROM).sort()).toEqual([...QUOTE_DECISION_ACTIONS].sort());
    });
});

describe('who may approve', () => {
    const revision = { createdByUserId: 'author' };
    const deal = { ownerUserId: 'deal-owner' };
    const approver = (over: Record<string, unknown> = {}) =>
        makeRequestContext('ADMIN', { userId: 'manager', tenantId: 't', heldModules: ['CRM'], ...over });

    it('a holder of crm.quotes_approve who neither wrote it nor owns the deal', () => {
        expect(quoteApprovalRefusal(approver(), revision, deal)).toBeNull();
    });

    it('never the revision\'s author or the deal\'s owner, an OWNER included', () => {
        expect(quoteApprovalRefusal(approver({ userId: 'author' }), revision, deal)).toBe('CRM_QUOTE_SELF_APPROVAL');
        expect(quoteApprovalRefusal(makeRequestContext('OWNER', { userId: 'deal-owner', heldModules: ['CRM'] }), revision, deal))
            .toBe('CRM_QUOTE_SELF_APPROVAL');
    });

    it('never a key, and never a caller without the key', () => {
        expect(quoteApprovalRefusal(approver({ apiKeyId: 'key-1' }), revision, deal)).toBe('CRM_QUOTE_DECISION_NEEDS_A_PERSON');
        expect(quoteApprovalRefusal(makeRequestContext('EDITOR', { userId: 'seller', heldModules: ['CRM'] }), revision, deal))
            .toBe('CRM_QUOTES_APPROVE_REQUIRED');
    });

    it('is OWNER and ADMIN by default, and no other built-in role', () => {
        expect(getPermissionsForRole('OWNER').crm.quotes_approve).toBe(true);
        expect(getPermissionsForRole('ADMIN').crm.quotes_approve).toBe(true);
        for (const role of ['EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'] as const) {
            expect(getPermissionsForRole(role).crm.quotes_approve).toBe(false);
        }
    });
});

describe('the decisions route', () => {
    function ctx(view = true) {
        const base = getPermissionsForRole('EDITOR');
        return {
            requestId: 'req-1',
            userId: 'user-1',
            tenantId: 'tenant-A',
            tenantSlug: 'acme',
            role: 'EDITOR',
            permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
            appPermissions: { ...base, crm: { ...base.crm, view } },
            heldModules: ['CRM'],
        };
    }
    function post(body: Record<string, unknown>, headers: Record<string, string> = {}) {
        const req = new NextRequest('http://localhost/api/t/acme/crm/quote-revisions/rev-1/decisions', {
            method: 'POST',
            body: JSON.stringify(body),
            headers: { 'content-type': 'application/json', ...headers },
        });
        return decisions.POST(req, { params: Promise.resolve({ tenantSlug: 'acme', revisionId: 'rev-1' }) });
    }

    beforeEach(() => {
        calls.length = 0;
        getTenantCtxMock.mockReset();
        getTenantCtxMock.mockResolvedValue(ctx());
    });

    it('refuses a caller without crm.view before the usecase', async () => {
        getTenantCtxMock.mockResolvedValue(ctx(false));
        const res = await post({ action: 'SUBMIT', expectedHash: HASH, commandId: 'command-1' });
        expect(res.status).toBe(403);
        expect(calls).toEqual([]);
    });

    it('hands the usecase the revision from the path and the command from the body', async () => {
        const res = await post({ action: 'SUBMIT', expectedHash: HASH, commandId: 'command-1' });
        expect(res.status).toBe(201);
        expect(calls[0][1]).toBe('rev-1');
        expect(calls[0][2]).toEqual({ action: 'SUBMIT', expectedHash: HASH, commandId: 'command-1' });
    });

    it('takes the command id from the header when the body has none, and answers 200 for a replay', async () => {
        const res = await post({ action: 'PRESENT', expectedHash: HASH }, { 'idempotency-key': 'seen-before-1' });
        expect(res.status).toBe(200);
        expect(calls[0][2]).toMatchObject({ commandId: 'seen-before-1' });
    });

    it('refuses a decision with no command id', async () => {
        const res = await post({ action: 'SUBMIT', expectedHash: HASH });
        expect(res.status).toBe(400);
        expect(calls).toEqual([]);
    });

    it('refuses a body naming a workspace, an actor, a status, a policy or an action it does not take', async () => {
        for (const extra of [
            { tenantId: 'tenant-B' },
            { actorUserId: 'someone' },
            { toStatus: 'ACCEPTED' },
            { policyJson: {} },
            { contentHash: HASH },
        ]) {
            const res = await post({ action: 'SUBMIT', expectedHash: HASH, commandId: 'command-1', ...extra });
            expect(res.status).toBe(400);
        }
        expect((await post({ action: 'EXPIRE', expectedHash: HASH, commandId: 'command-1' })).status).toBe(400);
        expect((await post({
            action: 'ACCEPT',
            expectedHash: HASH,
            commandId: 'command-1',
            acceptance: { method: 'EMAIL', customerAcceptedAt: '2026-12-14T10:00:00Z', approvedBy: 'x' },
        })).status).toBe(400);
        expect(calls).toEqual([]);
    });
});
