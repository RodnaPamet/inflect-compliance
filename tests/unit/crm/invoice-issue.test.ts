/**
 * Issuing through an accounting connection (Inflect Business P07.3a): the pure
 * rules and the routes. The issue itself (the attempt saved before sending,
 * duplicate clicks, a crash, a timeout, reconciling from the book, and the
 * database's own refusals) is proved against the database in
 * `tests/integration/crm-invoice-issue.test.ts`; this file proves:
 *
 *   • an answer settles an attempt only when it proves the outcome: a refusal
 *     the book answered, or a request that was never sent; any other answer,
 *     a 2xx included, is unknown until the invoice reads back as the entry's;
 *   • an attempt still being sent after the grace period reads unknown;
 *   • the request carries one item per line at the line's net, the revision's
 *     VAT and the attempt's tag, and never a free-text total;
 *   • the synthetic book stores an invoice before each fault, so a lost reply
 *     is an invoice the caller does not know about;
 *   • every route asks `crm.finance_review` before the usecase, takes the
 *     command id from the body or the header, and refuses a body naming an
 *     amount, a status, an issuer or a workspace.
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

const calls: Array<{ fn: string; args: unknown[] }> = [];
jest.mock('@/app-layer/usecases/crm/invoice-issue', () => {
    const record = (fn: string, result: (args: unknown[]) => unknown) =>
        jest.fn(async (...args: unknown[]) => {
            calls.push({ fn, args });
            return result(args);
        });
    return {
        ...jest.requireActual('@/app-layer/usecases/crm/invoice-issue'),
        issueCrmInvoiceIntent: record('issue', (args) => ({
            attempt: { id: 'att-1' },
            replayed: (args[2] as { commandId: string }).commandId === 'seen-before-1',
        })),
        reconcileCrmInvoiceAttempt: record('reconcile', () => ({ outcome: 'UNRESOLVED', reason: 'SEARCH_INCOMPLETE', replayed: false })),
        listCrmInvoiceAttemptCandidates: record('candidates', () => ({ candidates: [] })),
    };
});

import { NextRequest } from 'next/server';
import { CrmInvoiceAttemptState } from '@prisma/client';
import { getPermissionsForRole } from '@/lib/permissions';
import {
    CRM_INVOICE_ATTEMPT_STATES,
    CRM_INVOICE_RESOLVE_NOT_ISSUED_REASONS,
    attemptReferenceOf,
    classifyIssueAnswer,
    confirmReadBack,
    effectiveAttemptState,
    issueDraft,
} from '@/lib/crm/accounting/issue';
import { CRM_INVOICE_DISPATCH_GRACE_MS } from '@/lib/crm/accounting/issue-policy';
import { FixtureCrash, fixtureCompany, fixtureInvoiceId, fixtureTransport, type FixtureBook, type FixtureBookInvoice } from '@/lib/crm/accounting/fixture';
import { nulaAdapter } from '@/lib/crm/accounting/nula';
import { CRM_INVOICE_RECONCILE_RESOLUTIONS, boundedInvoiceNumber } from '@/app-layer/usecases/crm/invoice-issue';
import {
    CRM_INVOICE_RECONCILE_REASON_VALUES,
    CRM_INVOICE_RECONCILE_RESOLUTION_VALUES,
} from '@/app-layer/schemas/crm/invoice-intent.schemas';
import * as issueRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/issue/route';
import * as reconcileRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/reconcile/route';
import * as candidatesRoute from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/attempts/[attemptId]/candidates/route';

/** An in-memory synthetic book, numbered as the database keeps it. */
function memoryBook(connectionId: string): FixtureBook & { invoices: FixtureBookInvoice[] } {
    const invoices: FixtureBookInvoice[] = [];
    return {
        invoices,
        async issue(entry) {
            const bookNumber = invoices.length + 1;
            const invoice = { ...entry, bookNumber, bookInvoiceId: fixtureInvoiceId(connectionId, bookNumber), createdAt: new Date() };
            invoices.push(invoice);
            return invoice;
        },
        async find(id) {
            return invoices.find((i) => i.bookInvoiceId === id) ?? null;
        },
        async list(from) {
            return invoices.filter((i) => !from || i.createdAt >= from);
        },
    };
}

const DRAFT_INPUT = {
    customerExternalId: '',
    currency: 'EUR',
    taxMinor: 131667,
    invoicedOn: '2026-12-14',
    attemptReference: attemptReferenceOf('a'.repeat(24)),
    lines: [{ lineLabel: 'Кухня по поръчка', unitLabel: 'бр.', quantity: '1', netMinor: 658333 }],
};

describe('what an answer settles', () => {
    const answered = (status: number, over: Record<string, unknown> = {}) =>
        ({ kind: 'ANSWERED', status, invoiceId: null, invoiceNumber: null, body: 'JSON', ...over }) as Parameters<typeof classifyIssueAnswer>[0];

    it('settles only a refusal the book answered and a request never sent', () => {
        expect(classifyIssueAnswer({ kind: 'NOT_SENT' })).toMatchObject({ state: 'NOT_SENT', outcomeCode: 'NOT_REACHABLE' });
        for (const [status, code] of [[400, 'INVALID_REQUEST'], [401, 'REFUSED'], [403, 'REFUSED'], [404, 'NOT_FOUND'], [422, 'INVALID_REQUEST']] as const) {
            expect(classifyIssueAnswer(answered(status))).toMatchObject({ state: 'REFUSED', outcomeCode: code, answerStatus: status });
        }
    });

    it('leaves every other answer unknown, a 2xx without an id or in text included', () => {
        expect(classifyIssueAnswer({ kind: 'NO_ANSWER' })).toMatchObject({ state: 'UNKNOWN', outcomeCode: 'TIMEOUT' });
        for (const [answer, code] of [
            [answered(200), 'NO_INVOICE_ID'],
            [answered(201, { body: 'TEXT' }), 'ANSWERED_IN_TEXT'],
            [answered(200, { body: 'TOO_LARGE', invoiceId: '9' }), 'TOO_LARGE'],
            [answered(409), 'CONFLICT'],
            [answered(429), 'RATE_LIMITED'],
            [answered(502), 'UNAVAILABLE'],
            [answered(302), 'UNEXPECTED_STATUS'],
        ] as const) {
            expect(classifyIssueAnswer(answer)).toMatchObject({ state: 'UNKNOWN', outcomeCode: code });
        }
        // A 502 that names an invoice keeps the id for finance, still unknown.
        expect(classifyIssueAnswer(answered(502, { invoiceId: '77' }))).toMatchObject({ state: 'UNKNOWN', invoiceId: '77' });
    });

    it('takes a 2xx naming an invoice only as a claim, confirmed by reading it back', () => {
        expect(classifyIssueAnswer(answered(200, { invoiceId: '42', invoiceNumber: '0000000042' })))
            .toEqual({ state: 'CLAIMED', answerStatus: 200, invoiceId: '42', invoiceNumber: '0000000042' });
        const intent = { currency: 'EUR', grossMinor: 790000 };
        const closing = (amountMinor: number, currency = 'EUR') => ({
            ok: true as const,
            value: { externalId: '42', currency, amountMinor, unpaidMinor: amountMinor, operations: [] },
        }) as unknown as Parameters<typeof confirmReadBack>[1];
        expect(confirmReadBack(intent, closing(790000))).toEqual({ confirmed: true });
        expect(confirmReadBack(intent, closing(790001))).toEqual({ confirmed: false, outcomeCode: 'AMOUNT_MISMATCH' });
        expect(confirmReadBack(intent, closing(790000, 'BGN'))).toEqual({ confirmed: false, outcomeCode: 'AMOUNT_MISMATCH' });
        expect(confirmReadBack(intent, { ok: false, failure: 'TIMEOUT' } as unknown as Parameters<typeof confirmReadBack>[1]))
            .toEqual({ confirmed: false, outcomeCode: 'UNVERIFIED' });
    });

    it('reads an attempt still being sent after the grace period as unknown, and nothing else changes', () => {
        const dispatchedAt = new Date('2026-12-14T10:00:00Z');
        const at = (ms: number) => new Date(dispatchedAt.getTime() + ms);
        expect(effectiveAttemptState({ state: 'DISPATCHING', dispatchedAt }, at(CRM_INVOICE_DISPATCH_GRACE_MS - 1))).toBe('DISPATCHING');
        expect(effectiveAttemptState({ state: 'DISPATCHING', dispatchedAt }, at(CRM_INVOICE_DISPATCH_GRACE_MS))).toBe('UNKNOWN');
        for (const state of ['ACCEPTED', 'REFUSED', 'NOT_SENT', 'UNKNOWN', 'RESOLVED_LINKED', 'RESOLVED_NOT_ISSUED'] as const) {
            expect(effectiveAttemptState({ state, dispatchedAt }, at(10 * CRM_INVOICE_DISPATCH_GRACE_MS))).toBe(state);
        }
    });

    it('keeps its vocabularies equal to the database and the request schema', () => {
        expect([...CRM_INVOICE_ATTEMPT_STATES].sort()).toEqual(Object.values(CrmInvoiceAttemptState).sort());
        expect([...CRM_INVOICE_RECONCILE_RESOLUTION_VALUES]).toEqual([...CRM_INVOICE_RECONCILE_RESOLUTIONS]);
        expect([...CRM_INVOICE_RECONCILE_REASON_VALUES]).toEqual([...CRM_INVOICE_RESOLVE_NOT_ISSUED_REASONS]);
    });
});

describe('the request and the synthetic book', () => {
    it('sends one item per line at its net, the revision’s VAT and the attempt’s tag', () => {
        const draft = issueDraft({
            ...DRAFT_INPUT,
            customerExternalId: '1001',
            lines: [...DRAFT_INPUT.lines, { lineLabel: 'Монтаж', unitLabel: 'ч.', quantity: '12.5', netMinor: 62500 }],
        });
        expect(draft).toEqual({
            customerExternalId: '1001',
            currency: 'EUR',
            invoicedOn: '2026-12-14',
            paymentMethod: 'bank_transfer',
            priceType: 'net',
            vatAmount: '1316.67',
            items: [
                { quantity: '1', price: '6583.33', description: 'Кухня по поръчка (1 бр.)' },
                { quantity: '1', price: '625.00', description: 'Монтаж (12.5 ч.)' },
            ],
            tags: ['inflect:' + 'a'.repeat(24)],
        });
        expect(issueDraft({ ...DRAFT_INPUT, lines: [{ ...DRAFT_INPUT.lines[0], lineLabel: 'x'.repeat(900) }] }).items[0].description).toHaveLength(500);
    });

    it('stores the invoice before each fault, so a lost reply is an invoice the caller does not know about', async () => {
        const connectionId = 'conn-fixture-1';
        const customer = String(fixtureCompany(connectionId).customers[0].id);
        const draft = issueDraft({ ...DRAFT_INPUT, customerExternalId: customer });
        const book = memoryBook(connectionId);
        const ok = await nulaAdapter(fixtureTransport(connectionId, { book })).createInvoice(draft);
        expect(ok).toMatchObject({ kind: 'ANSWERED', status: 200, invoiceId: book.invoices[0].bookInvoiceId });
        expect(book.invoices[0]).toMatchObject({ grossMinor: 790000, netMinor: 658333, vatMinor: 131667, tags: draft.tags, bookCustomerId: customer });

        const faulty = (afterIssue: 'DROP_REPLY' | 'CRASH' | 'TEXT' | 'SERVER_ERROR' | 'NO_ID') =>
            nulaAdapter(fixtureTransport(connectionId, { book, faults: { afterIssue } })).createInvoice(draft);
        await expect(faulty('DROP_REPLY')).resolves.toEqual({ kind: 'NO_ANSWER' });
        await expect(faulty('CRASH')).rejects.toBeInstanceOf(FixtureCrash);
        expect(classifyIssueAnswer(await faulty('TEXT'))).toMatchObject({ state: 'UNKNOWN', outcomeCode: 'ANSWERED_IN_TEXT' });
        expect(classifyIssueAnswer(await faulty('SERVER_ERROR'))).toMatchObject({ state: 'UNKNOWN', outcomeCode: 'UNAVAILABLE' });
        expect(classifyIssueAnswer(await faulty('NO_ID'))).toMatchObject({ state: 'UNKNOWN', outcomeCode: 'NO_INVOICE_ID' });
        expect(book.invoices).toHaveLength(6);

        // A request never sent stores nothing; a timeout before the store stores nothing either.
        const unsent = await nulaAdapter(fixtureTransport(connectionId, { book, faults: { transport: { createInvoice: 'NOT_REACHABLE' } } })).createInvoice(draft);
        expect(unsent).toEqual({ kind: 'NOT_SENT' });
        const timedOut = await nulaAdapter(fixtureTransport(connectionId, { book, faults: { transport: { createInvoice: 'TIMEOUT' } } })).createInvoice(draft);
        expect(timedOut).toEqual({ kind: 'NO_ANSWER' });
        expect(book.invoices).toHaveLength(6);
        // A customer the book does not hold is refused.
        const refused = await nulaAdapter(fixtureTransport(connectionId, { book })).createInvoice({ ...draft, customerExternalId: '999999' });
        expect(classifyIssueAnswer(refused)).toMatchObject({ state: 'REFUSED', outcomeCode: 'INVALID_REQUEST' });
        expect(book.invoices).toHaveLength(6);
    });

    it('keeps an invoice number the book named only when it is short and printable', () => {
        expect(boundedInvoiceNumber('0000000042')).toBe('0000000042');
        // Kept exactly as the book wrote it.
        expect(boundedInvoiceNumber('F-2026/42 ')).toBe('F-2026/42 ');
        expect(boundedInvoiceNumber('x'.repeat(65))).toBeNull();
        expect(boundedInvoiceNumber('42\n43')).toBeNull();
        expect(boundedInvoiceNumber('')).toBeNull();
        expect(boundedInvoiceNumber(null)).toBeNull();
    });
});

describe('the issue routes', () => {
    function ctx(over: Record<string, boolean> = {}) {
        const base = getPermissionsForRole('EDITOR');
        return {
            requestId: 'req-1',
            userId: 'user-1',
            tenantId: 'tenant-A',
            tenantSlug: 'acme',
            role: 'EDITOR',
            permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
            appPermissions: { ...base, crm: { ...base.crm, ...over } },
            heldModules: ['CRM'],
        };
    }
    const json = (url: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
        new NextRequest(`http://localhost${url}`, {
            method,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            headers: { 'content-type': 'application/json', ...headers },
        });
    const intent = { params: Promise.resolve({ tenantSlug: 'acme', intentId: 'intent-1' }) };
    const attempt = { params: Promise.resolve({ tenantSlug: 'acme', intentId: 'intent-1', attemptId: 'att-1' }) };
    const ISSUE = '/api/t/acme/crm/finance/intents/intent-1/issue';
    const RECONCILE = '/api/t/acme/crm/finance/intents/intent-1/reconcile';
    const CANDIDATES = '/api/t/acme/crm/finance/intents/intent-1/attempts/att-1/candidates';

    beforeEach(() => {
        calls.length = 0;
        getTenantCtxMock.mockReset();
        getTenantCtxMock.mockResolvedValue(ctx({ finance_review: true }));
    });

    it('every route refuses a CRM user without crm.finance_review before the usecase', async () => {
        getTenantCtxMock.mockResolvedValue(ctx());
        const refused = [
            await issueRoute.POST(json(ISSUE, 'POST', { connectionId: 'conn-1', expectedVersion: 1, commandId: 'command-1' }), intent),
            await reconcileRoute.POST(json(RECONCILE, 'POST', {
                attemptId: 'att-1', expectedVersion: 1, resolution: 'NOT_ISSUED', reasonCode: 'NOT_IN_BOOK', commandId: 'command-1',
            }), intent),
            await candidatesRoute.GET(json(CANDIDATES, 'GET'), attempt),
        ];
        expect(refused.map((r) => r.status)).toEqual([403, 403, 403]);
        expect(calls).toEqual([]);
    });

    it('issues with the command from the body or the header, 201 then 200 for a replay, naming the connection only', async () => {
        const body = { connectionId: 'conn-1', expectedVersion: 2 };
        expect((await issueRoute.POST(json(ISSUE, 'POST', { ...body, commandId: 'command-1' }), intent)).status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'issue', args: [expect.anything(), 'intent-1', { ...body, commandId: 'command-1' }] });
        expect((await issueRoute.POST(json(ISSUE, 'POST', body, { 'idempotency-key': 'seen-before-1' }), intent)).status).toBe(200);
        expect((await issueRoute.POST(json(ISSUE, 'POST', body), intent)).status).toBe(400);
        for (const extra of [
            { grossMinor: 1 },
            { status: 'LINKED' },
            { issuer: 'MANUAL' },
            { customerExternalId: '1001' },
            { tags: ['x'] },
            { tenantId: 'tenant-B' },
        ]) {
            expect((await issueRoute.POST(json(ISSUE, 'POST', { ...body, commandId: 'command-2', ...extra }), intent)).status).toBe(400);
        }
        expect((await issueRoute.POST(json(ISSUE, 'POST', { expectedVersion: 2, commandId: 'command-3' }), intent)).status).toBe(400);
        expect(calls).toHaveLength(2);
    });

    it('reconciles with a closed resolution and reason, answering 200 whatever the book decided', async () => {
        const link = { attemptId: 'att-1', expectedVersion: 3, resolution: 'LINK', externalReference: '123456', sourceTimestamp: '2026-12-14T10:00:00Z' };
        const res = await reconcileRoute.POST(json(RECONCILE, 'POST', { ...link, commandId: 'command-1' }), intent);
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ outcome: 'UNRESOLVED', reason: 'SEARCH_INCOMPLETE' });
        expect(calls[0]).toMatchObject({ fn: 'reconcile', args: [expect.anything(), 'intent-1', { ...link, commandId: 'command-1' }] });
        expect((await reconcileRoute.POST(json(RECONCILE, 'POST', link, { 'idempotency-key': 'command-2' }), intent)).status).toBe(200);
        expect((await reconcileRoute.POST(json(RECONCILE, 'POST', link), intent)).status).toBe(400);
        for (const bad of [
            { resolution: 'REISSUE' },
            { resolution: 'NOT_ISSUED', reasonCode: 'BECAUSE' },
            { state: 'RESOLVED_LINKED' },
            { linkId: 'link-1' },
            { externalReference: 'x'.repeat(65) },
        ]) {
            expect((await reconcileRoute.POST(json(RECONCILE, 'POST', { ...link, commandId: 'command-3', ...bad }), intent)).status).toBe(400);
        }
        expect(calls).toHaveLength(2);
    });

    it('lists an attempt’s candidates', async () => {
        expect((await candidatesRoute.GET(json(CANDIDATES, 'GET'), attempt)).status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'candidates', args: [expect.anything(), 'intent-1', 'att-1'] });
    });
});
