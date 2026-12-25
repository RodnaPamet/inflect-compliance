/**
 * CRM's handoff to external books (Inflect Business P07.1): the folding keys,
 * the closed vocabularies and the routes. The handoff itself (one instruction
 * per accepted revision, the exclusions, replays, the CSV, references and
 * reviews, and the database's own refusals) is proved against the database
 * in `tests/integration/crm-invoice-handoffs.test.ts`; this file proves:
 *
 *   • an issuer and an invoice number fold so the same invoice typed two ways
 *     is one key, and nothing is left of a value with no letter or digit;
 *   • the exclusions, review reasons, decisions and settle reasons are the
 *     migration's CHECKs, and the statuses and step kinds the database enums;
 *   • every route asks `crm.finance_review` before the usecase, takes the
 *     command id from the body or the header, answers 201 or 200 for a replay
 *     or an unchanged reference, and refuses a body naming an amount, a
 *     status, an issuer route or a workspace;
 *   • a commit names the preview it confirms (`expectedContentHash`, a
 *     SHA-256 in lowercase hex) and is refused without one.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { codeOf } from '../../helpers/source-blocks';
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
jest.mock('@/app-layer/usecases/crm/invoice-handoffs', () => {
    const record = (fn: string, result: (args: unknown[]) => unknown) =>
        jest.fn(async (...args: unknown[]) => {
            calls.push({ fn, args });
            return result(args);
        });
    return {
        ...jest.requireActual('@/app-layer/usecases/crm/invoice-handoffs'),
        previewCrmInvoiceHandoff: record('preview', () => ({ rows: [] })),
        commitCrmInvoiceHandoff: record('commit', (args) => ({
            batch: { id: 'batch-1' },
            rows: [],
            replayed: (args[1] as { commandId: string }).commandId === 'seen-before-1',
        })),
        listCrmInvoiceHandoffs: record('list', () => ({ items: [], nextCursor: null })),
        getCrmInvoiceHandoff: record('get', () => ({ batch: { id: 'batch-1' }, rows: [] })),
        downloadCrmInvoiceHandoff: record('download', () => ({ filename: 'invoice-handoff-H-0007.csv', csv: 'handoff\nH-0007\n', instructions: 1 })),
    };
});
jest.mock('@/app-layer/usecases/crm/invoice-links', () => {
    const record = (fn: string, result: (args: unknown[]) => unknown) =>
        jest.fn(async (...args: unknown[]) => {
            calls.push({ fn, args });
            return result(args);
        });
    return {
        ...jest.requireActual('@/app-layer/usecases/crm/invoice-links'),
        recordCrmInvoiceReference: record('reference', (args) => {
            const body = args[2] as { commandId: string; externalReference: string };
            return { outcome: body.externalReference === 'SAME' ? 'UNCHANGED' : 'LINKED', replayed: body.commandId === 'seen-before-1' };
        }),
        decideCrmInvoiceReview: record('review', (args) => ({ replayed: (args[2] as { commandId: string }).commandId === 'seen-before-1' })),
    };
});

import { NextRequest } from 'next/server';
import { CrmInvoiceHandoffRowOutcome, CrmInvoiceIntentEventKind, CrmInvoiceIntentStatus, CrmInvoiceLinkState } from '@prisma/client';
import { getPermissionsForRole } from '@/lib/permissions';
import { foldInvoiceIssuerKey, foldInvoiceReferenceKey, singleLineText } from '@/lib/crm/invoice-reference';
import { CRM_INVOICE_HANDOFF_EXCLUSIONS, CRM_INVOICE_HANDOFF_ISSUER, CRM_INVOICE_HANDOFF_MAX } from '@/app-layer/usecases/crm/invoice-handoffs';
import {
    CRM_INVOICE_CONFIRM_REASONS,
    CRM_INVOICE_DISMISS_REASONS,
    CRM_INVOICE_REVIEW_DECISIONS,
    CRM_INVOICE_REVIEW_REASONS,
} from '@/app-layer/usecases/crm/invoice-links';
import { CRM_INVOICE_INTENT_STATUSES, CRM_INVOICE_REFERENCE_FROM } from '@/app-layer/usecases/crm/invoice-intents';
import {
    CRM_INVOICE_REVIEW_DECISION_VALUES,
    CRM_INVOICE_REVIEW_REASON_VALUES,
} from '@/app-layer/schemas/crm/invoice-intent.schemas';
import { eventReasonKey } from '@/app/t/[tenantSlug]/(app)/crm/finance/finance-ui';
import en from '../../../messages/en.json';
import bg from '../../../messages/bg.json';
import * as handoffs from '@/app/api/t/[tenantSlug]/crm/finance/handoffs/route';
import * as preview from '@/app/api/t/[tenantSlug]/crm/finance/handoffs/preview/route';
import * as handoff from '@/app/api/t/[tenantSlug]/crm/finance/handoffs/[batchId]/route';
import * as download from '@/app/api/t/[tenantSlug]/crm/finance/handoffs/[batchId]/download/route';
import * as references from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/references/route';
import * as review from '@/app/api/t/[tenantSlug]/crm/finance/intents/[intentId]/review/route';

const MIGRATION = codeOf(readFileSync(
    path.join(__dirname, '../../../prisma/migrations/20261214050100_crm_invoice_handoff/migration.sql'),
    'utf8',
));

// P07.3a replaced the row CHECK to add ISSUING to the exclusions; the newest CHECK is the one in force.
const ISSUE_MIGRATION = codeOf(readFileSync(
    path.join(__dirname, '../../../prisma/migrations/20261214070100_crm_invoice_issue/migration.sql'),
    'utf8',
));

// ERP's answer to a request added a review reason and its confirmation.
const ERP_MIGRATION = codeOf(readFileSync(
    path.join(__dirname, '../../../prisma/migrations/20261225120000_crm_invoice_issued_by_erp/migration.sql'),
    'utf8',
));

/** The quoted values of the one `IN (…)` list that follows `column` in a CHECK. */
function checkList(column: string, migration: string = MIGRATION): string[] {
    const shape = new RegExp(`"${column}" IN \\(([^)]*)\\)`).exec(migration);
    expect(shape).not.toBeNull();
    return shape![1].split(',').map((s) => s.trim().replace(/'/g, ''));
}

describe('the folding keys', () => {
    it('folds an issuer to its letters and digits in lower case, Cyrillic included', () => {
        expect(foldInvoiceIssuerKey('Microinvest Склад Pro')).toBe('microinvestскладpro');
        expect(foldInvoiceIssuerKey('  MICROINVEST склад pro ')).toBe('microinvestскладpro');
        expect(foldInvoiceIssuerKey('Ｎｕｌａ')).toBe('nula');
        expect(foldInvoiceIssuerKey(' — . ')).toBeNull();
        expect(foldInvoiceIssuerKey('a'.repeat(200))).toHaveLength(120);
    });

    it('folds a number without separators in upper case, and an all-digit number without its leading zeros', () => {
        expect(foldInvoiceReferenceKey('0000001234')).toBe('1234');
        expect(foldInvoiceReferenceKey('0000-001234')).toBe('1234');
        expect(foldInvoiceReferenceKey('1234')).toBe('1234');
        expect(foldInvoiceReferenceKey('0000')).toBe('0');
        expect(foldInvoiceReferenceKey('inv 2026/0042')).toBe('INV20260042');
        // A number with letters keeps its zeros: they may be part of the number.
        expect(foldInvoiceReferenceKey('ab-0042')).toBe('AB0042');
        expect(foldInvoiceReferenceKey(' / - # ')).toBeNull();
    });

    it('keeps one printable line as typed', () => {
        expect(singleLineText('  ORD-77\t12\n ')).toBe('ORD-77 12');
        expect(singleLineText('a\u0000b')).toBe('a b');
        expect(singleLineText(' \n ')).toBeNull();
        expect(singleLineText(null)).toBeNull();
    });
});

describe('the closed vocabularies', () => {
    it('the statuses, step kinds, link states and row outcomes are the database enums', () => {
        expect([...CRM_INVOICE_INTENT_STATUSES].sort()).toEqual(Object.values(CrmInvoiceIntentStatus).sort());
        expect(Object.values(CrmInvoiceIntentEventKind).sort()).toEqual(
            ['HANDED_OFF', 'HELD', 'ISSUE_STARTED', 'LINKED', 'OFFERED', 'RELEASED', 'REVIEW_OPENED', 'REVIEW_RESOLVED'],
        );
        expect(Object.values(CrmInvoiceLinkState).sort()).toEqual(['DISMISSED', 'EFFECTIVE', 'IN_REVIEW', 'SUPERSEDED']);
        expect(Object.values(CrmInvoiceHandoffRowOutcome).sort()).toEqual(['EXCLUDED', 'INCLUDED']);
    });

    it('the exclusions, review reasons and settle reasons are the CHECKs’ lists', () => {
        expect([...CRM_INVOICE_HANDOFF_EXCLUSIONS]).toEqual(checkList('exclusionCode', ISSUE_MIGRATION));
        expect(checkList('reviewReasonCode', ERP_MIGRATION)).toEqual([...CRM_INVOICE_REVIEW_REASONS]);
        expect(checkList('settleReasonCode', ERP_MIGRATION).sort()).toEqual(
            [...new Set([...CRM_INVOICE_DISMISS_REASONS, 'PRIOR_REFERENCE_WRONG'])].sort(),
        );
        expect([...CRM_INVOICE_REVIEW_DECISION_VALUES]).toEqual([...CRM_INVOICE_REVIEW_DECISIONS]);
        expect([...CRM_INVOICE_REVIEW_REASON_VALUES].sort()).toEqual([...new Set([...CRM_INVOICE_CONFIRM_REASONS, ...CRM_INVOICE_DISMISS_REASONS])].sort());
    });

    it('names an invoice only on an entry already handed off, through the one manual route, at most 100 to a handoff', () => {
        expect([...CRM_INVOICE_REFERENCE_FROM]).toEqual(['HANDED_OFF', 'LINKED']);
        expect(MIGRATION).toMatch(/"status"::text IN \('HANDED_OFF', 'LINKED'\)\) THEN\s+RAISE EXCEPTION 'CRM_INVOICE_LINK_INTENT/);
        expect(CRM_INVOICE_HANDOFF_ISSUER).toBe('MANUAL');
        expect(MIGRATION).toContain(`"issuer" = 'MANUAL'\n        AND "batchNumber" >= 1`);
        expect(CRM_INVOICE_HANDOFF_MAX).toBe(100);
        expect(MIGRATION).toContain('"instructionCount" BETWEEN 1 AND 100');
    });
});

describe("the queue sheet's history names every step and reason", () => {
    const finance = { en: en.modules.crm.finance, bg: bg.modules.crm.finance } as const;

    it.each(['en', 'bg'] as const)('%s: a label for every event kind, review reason and decision reason', (locale) => {
        const f = finance[locale] as unknown as Record<string, Record<string, unknown>>;
        expect(Object.keys(f.history.kind as Record<string, string>).sort()).toEqual(Object.values(CrmInvoiceIntentEventKind).sort());
        expect(Object.keys(f.reviewReason).sort()).toEqual([...CRM_INVOICE_REVIEW_REASONS].sort());
        expect(Object.keys(f.decisionReason).sort()).toEqual([...new Set([...CRM_INVOICE_CONFIRM_REASONS, ...CRM_INVOICE_DISMISS_REASONS])].sort());
    });

    it('reads an event’s reason by its kind', () => {
        expect(eventReasonKey('HELD', 'PRICE_ERROR')).toBe('crm.finance.holdReason.PRICE_ERROR');
        expect(eventReasonKey('REVIEW_OPENED', 'REFERENCE_DIFFERS')).toBe('crm.finance.reviewReason.REFERENCE_DIFFERS');
        expect(eventReasonKey('REVIEW_OPENED', 'ISSUED_BY_ERP')).toBe('crm.finance.reviewReason.ISSUED_BY_ERP');
        expect(eventReasonKey('REVIEW_RESOLVED', 'DUPLICATE')).toBe('crm.finance.decisionReason.DUPLICATE');
        expect(eventReasonKey('LINKED', 'OTHER')).toBeNull();
        expect(eventReasonKey('HELD', null)).toBeNull();
    });
});

describe('the handoff routes', () => {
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
    const slug = { params: Promise.resolve({ tenantSlug: 'acme' }) };
    const batch = { params: Promise.resolve({ tenantSlug: 'acme', batchId: 'batch-1' }) };
    const intent = { params: Promise.resolve({ tenantSlug: 'acme', intentId: 'intent-1' }) };

    beforeEach(() => {
        calls.length = 0;
        getTenantCtxMock.mockReset();
        getTenantCtxMock.mockResolvedValue(ctx({ finance_review: true }));
    });

    it('every route refuses a CRM user without crm.finance_review before the usecase', async () => {
        getTenantCtxMock.mockResolvedValue(ctx());
        const refused = [
            await handoffs.GET(json('/api/t/acme/crm/finance/handoffs', 'GET'), slug),
            await handoffs.POST(json('/api/t/acme/crm/finance/handoffs', 'POST', { intentIds: ['i-1'], commandId: 'command-1', expectedContentHash: 'a'.repeat(64) }), slug),
            await preview.POST(json('/api/t/acme/crm/finance/handoffs/preview', 'POST', { intentIds: ['i-1'] }), slug),
            await handoff.GET(json('/api/t/acme/crm/finance/handoffs/batch-1', 'GET'), batch),
            await download.GET(json('/api/t/acme/crm/finance/handoffs/batch-1/download', 'GET'), batch),
            await references.POST(json('/api/t/acme/crm/finance/intents/intent-1/references', 'POST', {
                externalIssuer: 'Microinvest', externalReference: '1', sourceTimestamp: '2026-12-01T10:00:00Z', expectedVersion: 2, commandId: 'command-1',
            }), intent),
            await review.POST(json('/api/t/acme/crm/finance/intents/intent-1/review', 'POST', {
                linkId: 'link-1', decision: 'DISMISS', reasonCode: 'DUPLICATE', expectedVersion: 3, commandId: 'command-1',
            }), intent),
        ];
        expect(refused.map((r) => r.status)).toEqual([403, 403, 403, 403, 403, 403, 403]);
        expect(calls).toEqual([]);
    });

    it('lists with its page, previews and reads one handoff', async () => {
        expect((await handoffs.GET(json('/api/t/acme/crm/finance/handoffs?limit=5&cursor=c-1&ignored=x', 'GET'), slug)).status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'list', args: [expect.anything(), { limit: 5, cursor: 'c-1' }] });
        expect((await handoffs.GET(json('/api/t/acme/crm/finance/handoffs?limit=0', 'GET'), slug)).status).toBe(400);
        expect((await preview.POST(json('/api/t/acme/crm/finance/handoffs/preview', 'POST', { intentIds: ['i-1', 'i-2'] }), slug)).status).toBe(200);
        expect(calls[1]).toMatchObject({ fn: 'preview', args: [expect.anything(), { intentIds: ['i-1', 'i-2'] }] });
        expect((await handoff.GET(json('/api/t/acme/crm/finance/handoffs/batch-1', 'GET'), batch)).status).toBe(200);
        expect(calls[2]).toMatchObject({ fn: 'get', args: [expect.anything(), 'batch-1'] });
    });

    it('commits with the command from the body or the header and the preview it confirms, 201 then 200 for a replay, and names intents only', async () => {
        const url = '/api/t/acme/crm/finance/handoffs';
        const expectedContentHash = 'a'.repeat(64);
        const first = await handoffs.POST(json(url, 'POST', { intentIds: ['i-1'], commandId: 'command-1', expectedContentHash }), slug);
        expect(first.status).toBe(201);
        expect(calls[0]).toEqual({ fn: 'commit', args: [expect.anything(), { intentIds: ['i-1'], commandId: 'command-1', expectedContentHash }] });
        const replay = await handoffs.POST(json(url, 'POST', { intentIds: ['i-1'], expectedContentHash }, { 'idempotency-key': 'seen-before-1' }), slug);
        expect(replay.status).toBe(200);
        expect((await handoffs.POST(json(url, 'POST', { intentIds: ['i-1'], expectedContentHash }), slug)).status).toBe(400);
        for (const body of [
            { intentIds: [], commandId: 'command-2', expectedContentHash },
            { intentIds: Array.from({ length: 101 }, (_, i) => `i-${i}`), commandId: 'command-2', expectedContentHash },
            { intentIds: ['i-1'], commandId: 'command-2', expectedContentHash, issuer: 'NATIVE' },
            { intentIds: ['i-1'], commandId: 'command-2', expectedContentHash, grossMinor: 1 },
            { intentIds: ['i-1'], commandId: 'command-2', expectedContentHash, tenantId: 'tenant-B' },
            { revisionIds: ['rev-1'], commandId: 'command-2', expectedContentHash },
            // No preview named, or not a SHA-256 in lowercase hex.
            { intentIds: ['i-1'], commandId: 'command-2' },
            { intentIds: ['i-1'], commandId: 'command-2', expectedContentHash: 'A'.repeat(64) },
            { intentIds: ['i-1'], commandId: 'command-2', expectedContentHash: 'a'.repeat(63) },
            { intentIds: ['i-1'], commandId: 'command-2', expectedContentHash: null },
        ]) {
            expect((await handoffs.POST(json(url, 'POST', body), slug)).status).toBe(400);
        }
        expect(calls).toHaveLength(2);
    });

    it('downloads the handoff as CSV', async () => {
        const res = await download.GET(json('/api/t/acme/crm/finance/handoffs/batch-1/download', 'GET'), batch);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
        expect(res.headers.get('content-disposition')).toContain('invoice-handoff-H-0007.csv');
        expect(await res.text()).toBe('handoff\nH-0007\n');
        expect(calls[0]).toMatchObject({ fn: 'download', args: [expect.anything(), 'batch-1', { locale: expect.any(String) }] });
    });

    it('records a reference: 201 when it links, 200 when unchanged or replayed; nothing but the reference in the body', async () => {
        const url = '/api/t/acme/crm/finance/intents/intent-1/references';
        const body = { externalIssuer: 'Microinvest', externalReference: '0000001234', sourceTimestamp: '2026-12-01T10:00:00Z', expectedVersion: 2 };
        expect((await references.POST(json(url, 'POST', { ...body, commandId: 'command-1' }), intent)).status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'reference', args: [expect.anything(), 'intent-1', { ...body, commandId: 'command-1' }] });
        expect((await references.POST(json(url, 'POST', { ...body, externalReference: 'SAME', commandId: 'command-2' }), intent)).status).toBe(200);
        expect((await references.POST(json(url, 'POST', body, { 'idempotency-key': 'seen-before-1' }), intent)).status).toBe(200);
        expect((await references.POST(json(url, 'POST', body), intent)).status).toBe(400);
        for (const extra of [{ state: 'EFFECTIVE' }, { issuer: 'MANUAL' }, { intentId: 'intent-2' }, { linkSource: 'API' }, { tenantId: 'tenant-B' }]) {
            expect((await references.POST(json(url, 'POST', { ...body, commandId: 'command-3', ...extra }), intent)).status).toBe(400);
        }
        expect(calls).toHaveLength(3);
    });

    it('decides a review with a closed decision and reason', async () => {
        const url = '/api/t/acme/crm/finance/intents/intent-1/review';
        const body = { linkId: 'link-1', decision: 'CONFIRM', reasonCode: 'PRIOR_REFERENCE_WRONG', expectedVersion: 3 };
        expect((await review.POST(json(url, 'POST', { ...body, commandId: 'command-1' }), intent)).status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'review', args: [expect.anything(), 'intent-1', { ...body, commandId: 'command-1' }] });
        expect((await review.POST(json(url, 'POST', body, { 'idempotency-key': 'seen-before-1' }), intent)).status).toBe(200);
        for (const bad of [{ decision: 'REPLACE' }, { reasonCode: 'BECAUSE' }, { state: 'EFFECTIVE' }]) {
            expect((await review.POST(json(url, 'POST', { ...body, commandId: 'command-2', ...bad }), intent)).status).toBe(400);
        }
        expect(calls).toHaveLength(2);
    });
});
