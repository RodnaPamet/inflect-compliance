/**
 * CRM's delivery-note routes (Inflect Business P10.3): each asks its key
 * before the usecase, takes a strict body, and answers as documented. The
 * usecases are proved against the database in
 * `tests/integration/crm-delivery-notes.test.ts`.
 *
 *   • templates are the sales manager's (`crm.team_manage`); the choices a
 *     note may be issued on are read with either that key or
 *     `crm.fulfilment`;
 *   • fulfilment (the order as a warehouse sees it, a draft, an issue) is
 *     `crm.fulfilment`'s; the stored document is read with it or `crm.view`;
 *   • no body names a number, a hash, a date, a status or a workspace;
 *   • an issue takes a command id from the body or the header and answers
 *     201 for a new note and 200 for a replay;
 *   • a PDF says whether it is a draft or the issued note.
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
const record = (fn: string, result: (args: unknown[]) => unknown) =>
    jest.fn(async (...args: unknown[]) => {
        calls.push({ fn, args });
        return result(args);
    });
const PDF = Buffer.from('%PDF-1.7 test');
jest.mock('@/app-layer/usecases/crm/delivery-note-templates', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/delivery-note-templates'),
    listCrmDeliveryNoteTemplates: record('listTemplates', () => ({ templates: [] })),
    listCrmDeliveryNoteTemplateChoices: record('templateChoices', () => ({ templates: [] })),
    getCrmDeliveryNoteTemplate: record('getTemplate', () => ({ id: 'tpl-1' })),
    createCrmDeliveryNoteTemplate: record('createTemplate', () => ({ id: 'tpl-1' })),
    updateCrmDeliveryNoteTemplate: record('updateTemplate', () => ({ id: 'tpl-1' })),
    addCrmDeliveryNoteTemplateVersion: record('addVersion', () => ({ id: 'tpl-1' })),
    previewCrmDeliveryNoteTemplate: record('previewTemplate', () => ({ bytes: PDF, fileName: 'template-draft.pdf' })),
}));
jest.mock('@/app-layer/usecases/crm/delivery-notes', () => ({
    ...jest.requireActual('@/app-layer/usecases/crm/delivery-notes'),
    listCrmFulfilmentOrders: record('listOrders', () => ({ orders: [], nextCursor: null })),
    getCrmFulfilmentOrder: record('getOrder', () => ({ order: { id: 'order-1' } })),
    previewCrmDeliveryNote: record('previewNote', () => ({ bytes: PDF, fileName: 'delivery-note-draft.pdf' })),
    issueCrmDeliveryNote: record('issueNote', (args) => {
        const input = args[2] as { commandId: string };
        return { outcome: 'ISSUED', note: { id: 'note-1' }, replayed: input.commandId === 'seen-before-1' };
    }),
    getCrmDeliveryNoteDocument: record('document', () => ({
        bytes: PDF,
        fileName: 'DN-0001.pdf',
        note: { contentHash: 'c'.repeat(64), sha256: 'd'.repeat(64) },
    })),
}));

import { NextRequest } from 'next/server';
import { getPermissionsForRole } from '@/lib/permissions';
import * as templates from '@/app/api/t/[tenantSlug]/admin/crm/delivery-note-templates/route';
import * as template from '@/app/api/t/[tenantSlug]/admin/crm/delivery-note-templates/[templateId]/route';
import * as versions from '@/app/api/t/[tenantSlug]/admin/crm/delivery-note-templates/[templateId]/versions/route';
import * as templatePreview from '@/app/api/t/[tenantSlug]/admin/crm/delivery-note-templates/[templateId]/preview/route';
import * as choices from '@/app/api/t/[tenantSlug]/crm/delivery-note-templates/route';
import * as orders from '@/app/api/t/[tenantSlug]/crm/fulfilment/orders/route';
import * as order from '@/app/api/t/[tenantSlug]/crm/fulfilment/orders/[orderId]/route';
import * as notePreview from '@/app/api/t/[tenantSlug]/crm/fulfilment/movements/[movementId]/delivery-note-preview/route';
import * as notes from '@/app/api/t/[tenantSlug]/crm/fulfilment/movements/[movementId]/delivery-notes/route';
import * as document from '@/app/api/t/[tenantSlug]/crm/delivery-notes/[noteId]/document/route';

function ctx(role: 'ADMIN' | 'EDITOR' | 'READER' = 'ADMIN', over: Record<string, boolean> = {}) {
    const base = getPermissionsForRole(role);
    return {
        requestId: 'req-1',
        userId: 'user-1',
        tenantId: 'tenant-A',
        tenantSlug: 'acme',
        role,
        permissions: { canRead: true, canWrite: role !== 'READER', canAdmin: role === 'ADMIN', canAudit: false, canExport: false },
        appPermissions: { ...base, crm: { ...base.crm, ...over } },
        heldModules: ['CRM'],
    };
}
/** A warehouse member: a READER whose custom role grants fulfilment and nothing else of CRM. */
function warehouse() {
    const base = getPermissionsForRole('READER');
    const crm = Object.fromEntries(Object.keys(base.crm).map((k) => [k, k === 'fulfilment']));
    return { ...ctx('READER'), appPermissions: { ...base, crm } };
}
const json = (url: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost${url}`, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { 'content-type': 'application/json', ...headers },
    });
const slug = { params: Promise.resolve({ tenantSlug: 'acme' }) };
const tpl = { params: Promise.resolve({ tenantSlug: 'acme', templateId: 'tpl-1' }) };
const ord = { params: Promise.resolve({ tenantSlug: 'acme', orderId: 'order-1' }) };
const mov = { params: Promise.resolve({ tenantSlug: 'acme', movementId: 'mov-1' }) };
const note = { params: Promise.resolve({ tenantSlug: 'acme', noteId: 'note-1' }) };
const ADMIN = '/api/t/acme/admin/crm/delivery-note-templates';
const DEFINITION = { fields: [], closingLineEn: null, closingLineBg: null, showWarehouse: true, showLot: false };
const DRAFT = { templateId: 'tpl-1', templateVersion: 1, locale: 'bg', deliverToAddress: null, fieldValues: {} };

beforeEach(() => {
    calls.length = 0;
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctx('ADMIN'));
});

describe('the template routes', () => {
    it('list, add, read, change and version a template for a sales manager only', async () => {
        expect((await templates.GET(json(ADMIN, 'GET'), slug)).status).toBe(200);
        const created = await templates.POST(json(ADMIN, 'POST', { templateLabel: 'Standard', definition: DEFINITION }), slug);
        expect(created.status).toBe(201);
        expect(calls[1]).toMatchObject({ fn: 'createTemplate', args: [expect.anything(), { templateLabel: 'Standard', definition: DEFINITION }] });
        expect((await template.GET(json(`${ADMIN}/tpl-1`, 'GET'), tpl)).status).toBe(200);
        expect((await template.PATCH(json(`${ADMIN}/tpl-1`, 'PATCH', { expectedVersion: 2, retired: true }), tpl)).status).toBe(200);
        expect(calls[3]).toMatchObject({ fn: 'updateTemplate', args: [expect.anything(), 'tpl-1', { expectedVersion: 2, retired: true }] });
        const version = await versions.POST(json(`${ADMIN}/tpl-1/versions`, 'POST', { expectedVersion: 3, definition: DEFINITION }), tpl);
        expect(version.status).toBe(201);
        expect(calls[4]).toMatchObject({ fn: 'addVersion', args: [expect.anything(), 'tpl-1', { expectedVersion: 3, definition: DEFINITION }] });

        for (const who of [ctx('ADMIN', { team_manage: false }), warehouse()]) {
            getTenantCtxMock.mockResolvedValue(who);
            const before = calls.length;
            expect((await templates.GET(json(ADMIN, 'GET'), slug)).status).toBe(403);
            expect((await templates.POST(json(ADMIN, 'POST', { templateLabel: 'x', definition: DEFINITION }), slug)).status).toBe(403);
            expect((await template.PATCH(json(`${ADMIN}/tpl-1`, 'PATCH', { expectedVersion: 2, retired: true }), tpl)).status).toBe(403);
            expect((await versions.POST(json(`${ADMIN}/tpl-1/versions`, 'POST', { expectedVersion: 3, definition: DEFINITION }), tpl)).status).toBe(403);
            expect((await templatePreview.GET(json(`${ADMIN}/tpl-1/preview?locale=en`, 'GET'), tpl)).status).toBe(403);
            expect(calls).toHaveLength(before);
        }
    });

    it('refuses a workspace, a version, a hash, an unknown member or an empty change', async () => {
        for (const body of [
            { templateLabel: 'x', definition: DEFINITION, tenantId: 'tenant-B' },
            { templateLabel: 'x', definition: { ...DEFINITION, definitionHash: 'h' } },
            { templateLabel: 'x', definition: { ...DEFINITION, layout: 'v2' } },
            { templateLabel: 'x', definition: { ...DEFINITION, fields: [{ key: 'a', kind: 'TEXT', required: true, labelEn: 'A', labelBg: 'А', default: 'x' }] } },
            { templateLabel: 'x', definition: DEFINITION, latestVersion: 4 },
        ]) {
            expect((await templates.POST(json(ADMIN, 'POST', body), slug)).status).toBe(400);
        }
        for (const body of [{ expectedVersion: 2 }, { expectedVersion: 2, latestVersion: 1 }, { expectedVersion: 2, retiredAt: null }]) {
            expect((await template.PATCH(json(`${ADMIN}/tpl-1`, 'PATCH', body), tpl)).status).toBe(400);
        }
        expect((await versions.POST(json(`${ADMIN}/tpl-1/versions`, 'POST', { definition: DEFINITION }), tpl)).status).toBe(400);
        expect((await versions.POST(json(`${ADMIN}/tpl-1/versions`, 'POST', { expectedVersion: 3, definition: DEFINITION, versionNumber: 9 }), tpl)).status).toBe(400);
        expect(calls).toHaveLength(0);
    });

    it('previews a template as a draft PDF in the language asked, stored nowhere', async () => {
        const res = await templatePreview.GET(json(`${ADMIN}/tpl-1/preview?locale=bg&version=2`, 'GET'), tpl);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('application/pdf');
        expect(res.headers.get('x-delivery-note-document')).toBe('draft');
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        expect(calls[0]).toMatchObject({ fn: 'previewTemplate', args: [expect.anything(), 'tpl-1', 'bg', 2] });
        expect((await templatePreview.GET(json(`${ADMIN}/tpl-1/preview?locale=en`, 'GET'), tpl)).status).toBe(200);
        expect(calls[1]).toMatchObject({ fn: 'previewTemplate', args: [expect.anything(), 'tpl-1', 'en', null] });
        expect((await templatePreview.GET(json(`${ADMIN}/tpl-1/preview?locale=de`, 'GET'), tpl)).status).toBe(400);
        expect((await templatePreview.GET(json(`${ADMIN}/tpl-1/preview?locale=en&tenantId=x`, 'GET'), tpl)).status).toBe(400);
        expect(calls).toHaveLength(2);
    });

    it('offers the templates a note may be issued on to fulfilment and to the sales manager, and to nobody else', async () => {
        getTenantCtxMock.mockResolvedValue(warehouse());
        expect((await choices.GET(json('/api/t/acme/crm/delivery-note-templates', 'GET'), slug)).status).toBe(200);
        getTenantCtxMock.mockResolvedValue(ctx('ADMIN', { fulfilment: false }));
        expect((await choices.GET(json('/api/t/acme/crm/delivery-note-templates', 'GET'), slug)).status).toBe(200);
        getTenantCtxMock.mockResolvedValue(ctx('EDITOR', { fulfilment: false, team_manage: false }));
        expect((await choices.GET(json('/api/t/acme/crm/delivery-note-templates', 'GET'), slug)).status).toBe(403);
        expect(calls.map((c) => c.fn)).toEqual(['templateChoices', 'templateChoices']);
    });
});

describe('the fulfilment routes', () => {
    it('read confirmed orders for fulfilment only, never for a CRM reader without the key', async () => {
        getTenantCtxMock.mockResolvedValue(warehouse());
        expect((await orders.GET(json('/api/t/acme/crm/fulfilment/orders?status=CONFIRMED&limit=20', 'GET'), slug)).status).toBe(200);
        expect(calls[0]).toMatchObject({ fn: 'listOrders', args: [expect.anything(), { status: 'CONFIRMED', limit: 20 }] });
        expect((await order.GET(json('/api/t/acme/crm/fulfilment/orders/order-1', 'GET'), ord)).status).toBe(200);
        expect(calls[1]).toMatchObject({ fn: 'getOrder', args: [expect.anything(), 'order-1'] });
        expect((await orders.GET(json('/api/t/acme/crm/fulfilment/orders?limit=101', 'GET'), slug)).status).toBe(400);

        getTenantCtxMock.mockResolvedValue(ctx('EDITOR', { fulfilment: false }));
        expect((await orders.GET(json('/api/t/acme/crm/fulfilment/orders', 'GET'), slug)).status).toBe(403);
        expect((await order.GET(json('/api/t/acme/crm/fulfilment/orders/order-1', 'GET'), ord)).status).toBe(403);
        expect(calls).toHaveLength(2);
    });

    it('draws a draft note as a PDF without storing it', async () => {
        getTenantCtxMock.mockResolvedValue(warehouse());
        const res = await notePreview.POST(json('/api/t/acme/crm/fulfilment/movements/mov-1/delivery-note-preview', 'POST', DRAFT), mov);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('application/pdf');
        expect(res.headers.get('x-delivery-note-document')).toBe('draft');
        expect(calls[0]).toMatchObject({ fn: 'previewNote', args: [expect.anything(), 'mov-1', DRAFT] });
        // A draft takes no command id: nothing is written.
        expect((await notePreview.POST(json('/api/t/acme/crm/fulfilment/movements/mov-1/delivery-note-preview', 'POST', { ...DRAFT, commandId: 'c-1' }), mov)).status).toBe(400);
        expect(calls).toHaveLength(1);
    });

    it('issues a note with a command id from the body or the header, 201 then 200 for a replay', async () => {
        getTenantCtxMock.mockResolvedValue(warehouse());
        const url = '/api/t/acme/crm/fulfilment/movements/mov-1/delivery-notes';
        const fresh = await notes.POST(json(url, 'POST', { ...DRAFT, commandId: 'note-cmd-1' }), mov);
        expect(fresh.status).toBe(201);
        expect(calls[0]).toMatchObject({ fn: 'issueNote', args: [expect.anything(), 'mov-1', { ...DRAFT, commandId: 'note-cmd-1' }] });
        const replay = await notes.POST(json(url, 'POST', DRAFT, { 'idempotency-key': 'seen-before-1' }), mov);
        expect(replay.status).toBe(200);
        expect(calls[1]).toMatchObject({ fn: 'issueNote', args: [expect.anything(), 'mov-1', { ...DRAFT, commandId: 'seen-before-1' }] });

        const missing = await notes.POST(json(url, 'POST', DRAFT), mov);
        expect(missing.status).toBe(400);
        expect(await missing.json()).toMatchObject({ error: { details: { reason: 'CRM_COMMAND_ID_REQUIRED' } } });
        expect(calls).toHaveLength(2);
    });

    it('refuses a number, a hash, a date, an order, a workspace or an issuer in the body', async () => {
        getTenantCtxMock.mockResolvedValue(warehouse());
        const url = '/api/t/acme/crm/fulfilment/movements/mov-1/delivery-notes';
        for (const extra of [
            { noteNumber: 9 },
            { contentHash: 'x' },
            { deliveredAt: '2026-12-01' },
            { orderId: 'order-2' },
            { tenantId: 'tenant-B' },
            { issuedByUserId: 'user-2' },
            { locale: 'de' },
        ]) {
            expect((await notes.POST(json(url, 'POST', { ...DRAFT, commandId: 'c-1', ...extra }), mov)).status).toBe(400);
        }
        expect(calls).toHaveLength(0);
    });

    it('refuses a draft or an issue to a sales manager or reader without the fulfilment key', async () => {
        getTenantCtxMock.mockResolvedValue(ctx('ADMIN', { fulfilment: false }));
        expect((await notePreview.POST(json('/api/t/acme/crm/fulfilment/movements/mov-1/delivery-note-preview', 'POST', DRAFT), mov)).status).toBe(403);
        expect((await notes.POST(json('/api/t/acme/crm/fulfilment/movements/mov-1/delivery-notes', 'POST', { ...DRAFT, commandId: 'c-1' }), mov)).status).toBe(403);
        expect(calls).toHaveLength(0);
    });
});

describe('the stored delivery note', () => {
    it('serves the issued PDF with its content hash and SHA-256 to fulfilment or a CRM reader', async () => {
        for (const who of [warehouse(), ctx('READER', { fulfilment: false })]) {
            getTenantCtxMock.mockResolvedValue(who);
            const res = await document.GET(json('/api/t/acme/crm/delivery-notes/note-1/document', 'GET'), note);
            expect(res.status).toBe(200);
            expect(res.headers.get('content-type')).toBe('application/pdf');
            expect(res.headers.get('x-delivery-note-document')).toBe('issued');
            expect(res.headers.get('x-delivery-note-content-hash')).toBe('c'.repeat(64));
            expect(res.headers.get('x-delivery-note-sha256')).toBe('d'.repeat(64));
            expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        }
        expect(calls.map((c) => c.args[1])).toEqual(['note-1', 'note-1']);

        const nobody = ctx('READER');
        getTenantCtxMock.mockResolvedValue({ ...nobody, appPermissions: { ...nobody.appPermissions, crm: { ...nobody.appPermissions.crm, view: false, fulfilment: false } } });
        expect((await document.GET(json('/api/t/acme/crm/delivery-notes/note-1/document', 'GET'), note)).status).toBe(403);
        expect(calls).toHaveLength(2);
    });
});
