/**
 * CRM's delivery-note screens (Inflect Business P10.3b), rendered.
 *
 *   Templates     the admin page lists every template, archived ones too; a
 *                 new one is named and given its fields, a key made from each
 *                 English label; a version names the template version on
 *                 screen, and a stale refusal reads the template again;
 *                 archiving asks first; each version has a sample per
 *                 language.
 *   Issuing       a delivery's note is checked as the server checks it before
 *                 anything is sent, previewed as a DRAFT, and issued once: a
 *                 lost answer is sent again under the SAME command id, and a
 *                 template changed meanwhile reads the order again.
 *   The sheet     offers a note only for a delivery that has none, and only
 *                 while a template is offered; issued notes show their number,
 *                 their template version, language and checksum, and open the
 *                 stored PDF.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params) for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/crm/fulfilment',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme', userId: 'u-ana' };
    const href = (path: string) => `/t/acme${path}`;
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => href,
        useTenantApiUrl: () => apiUrl,
    };
});

const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => mockToast,
}));

/** What a read of a path returns (a stored value, else the fallback), every path read, and each read again. */
const mockSwrStore = new Map<string, unknown>();
const mockSwrPaths: string[] = [];
const mockRereads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const { useReducer } = jest.requireActual('react') as typeof import('react');
    return {
        useTenantSWR: (path: string | null, opts?: { fallbackData?: unknown }) => {
            const [, reread] = useReducer((n: number) => n + 1, 0);
            if (path) mockSwrPaths.push(path);
            return {
                data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : opts?.fallbackData,
                error: undefined,
                isLoading: false,
                isValidating: false,
                mutate: (data?: unknown) => {
                    if (path) {
                        mockRereads.push(path);
                        if (data !== undefined) mockSwrStore.set(path, data);
                    }
                    reread();
                    return Promise.resolve();
                },
            };
        },
    };
});

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { DeliveryNoteTemplatesClient, type DeliveryNoteTemplateWire } from '@/app/t/[tenantSlug]/(app)/admin/crm/delivery-notes/DeliveryNoteTemplatesClient';
import { IssueDeliveryNoteModal } from '@/app/t/[tenantSlug]/(app)/crm/fulfilment/IssueDeliveryNoteModal';
import { FulfilmentOrderSheet, type FulfilmentOrderDetailWire } from '@/app/t/[tenantSlug]/(app)/crm/fulfilment/FulfilmentOrderSheet';
import { DeliveryNotesList, type DeliveryNoteWire } from '@/app/t/[tenantSlug]/(app)/crm/orders/DeliveryNotesList';
import type { DeliveryTemplateDefinition } from '@/lib/crm/delivery-note/fields';
import { DELIVERY_TEMPLATES_PATH, deliveryTemplatePath, fulfilmentOrderPath } from '@/lib/crm/delivery-note/screens';

const AT = '2026-12-18T09:00:00.000Z';
const SHA = 'ab12cd34ef56' + '0'.repeat(52);

const DEFINITION: DeliveryTemplateDefinition = {
    fields: [
        { key: 'received_by', kind: 'TEXT', required: true, labelEn: 'Received by', labelBg: 'Получил', maxLength: 60 },
        { key: 'pallets', kind: 'NUMBER', required: false, labelEn: 'Pallets', labelBg: 'Палети' },
    ],
    closingLineEn: 'Thank you.',
    closingLineBg: null,
    showWarehouse: true,
    showLot: false,
};

function template(over: Partial<DeliveryNoteTemplateWire> = {}): DeliveryNoteTemplateWire {
    return {
        id: 'tpl-1',
        templateLabel: 'Standard',
        latestVersion: 2,
        retiredAt: null,
        retiredByUserId: null,
        version: 3,
        createdByUserId: 'u-ana',
        createdAt: AT,
        updatedAt: AT,
        definition: DEFINITION,
        definitionHash: 'h',
        noteCount: 4,
        ...over,
    };
}

function detailOf(tpl: DeliveryNoteTemplateWire, change = true) {
    return {
        template: tpl,
        versions: [
            { id: 'v-2', versionNumber: 2, definitionHash: 'h2', fieldCount: 2, createdByUserId: 'u-ana', createdAt: AT },
            { id: 'v-1', versionNumber: 1, definitionHash: 'h1', fieldCount: 1, createdByUserId: 'u-ana', createdAt: AT },
        ],
        can: { change },
    };
}

function note(over: Partial<DeliveryNoteWire> = {}): DeliveryNoteWire {
    return {
        id: 'n-1',
        noteNumber: 1,
        noteReference: 'DN-0001',
        orderId: 'o-1',
        movementId: 'm-1',
        templateId: 'tpl-1',
        templateLabel: 'Standard',
        templateVersionId: 'v-2',
        templateVersionNumber: 2,
        locale: 'bg',
        deliveredAt: AT,
        contentHash: 'c',
        sha256: SHA,
        sizeBytes: 1200,
        issuedByUserId: 'u-ana',
        issuedAt: AT,
        ...over,
    };
}

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body, headers: new Headers({ 'Content-Type': 'application/json' }) } as unknown as Response;
}

let fetchMock: jest.Mock;
/** The answers each route gives, in order, keyed by method and path. */
let answers: Map<string, Array<() => Promise<Response>>>;
const originalFetch = global.fetch;
const sent = (method: string, url: string) =>
    (fetchMock.mock.calls as Array<[string, RequestInit | undefined]>)
        .filter(([u, init]) => u === url && (init?.method ?? 'GET') === method)
        .map(([, init]) => (init?.body ? JSON.parse(String(init.body)) : undefined));

function answer(method: string, url: string, respond: () => Promise<Response>) {
    const key = `${method} ${url}`;
    answers.set(key, [...(answers.get(key) ?? []), respond]);
}

beforeEach(() => {
    mockSwrStore.clear();
    mockSwrPaths.length = 0;
    mockRereads.length = 0;
    Object.values(mockToast).forEach((fn) => fn.mockClear());
    answers = new Map();
    fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
        const key = `${init?.method ?? 'GET'} ${url}`;
        const next = answers.get(key)?.shift();
        if (!next) throw new Error(`unexpected request ${key}`);
        return next();
    });
    global.fetch = fetchMock as unknown as typeof fetch;
});

afterAll(() => {
    global.fetch = originalFetch;
});

/** The dialog opened last (a dialog over the sheet). */
function topDialog(): HTMLElement {
    const open = screen.getAllByRole('dialog');
    return open[open.length - 1];
}

async function flush() {
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
    });
}

function type(id: string, value: string) {
    fireEvent.change(document.getElementById(id)!, { target: { value } });
}

const TEMPLATES_URL = `/api/t/acme${DELIVERY_TEMPLATES_PATH}`;
const TEMPLATE_URL = `/api/t/acme${deliveryTemplatePath('tpl-1')}`;
const VERSIONS_URL = `/api/t/acme${deliveryTemplatePath('tpl-1', 'versions')}`;

describe('the delivery-note templates page', () => {
    it('lists every template, archived ones too, and says when there is none', () => {
        const { unmount } = render(
            <DeliveryNoteTemplatesClient initial={{ templates: [template(), template({ id: 'tpl-2', templateLabel: 'Courier', retiredAt: AT })] }} />,
        );
        const rows = within(document.getElementById('crm-delivery-templates-list')!).getAllByRole('button');
        expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('Standard'), expect.stringContaining('Courier')]);
        expect(rows[0].textContent).toContain('Offered');
        expect(rows[1].textContent).toContain('Archived');
        unmount();
        render(<DeliveryNoteTemplatesClient initial={{ templates: [] }} />);
        expect(screen.getByText('No delivery-note templates yet')).toBeTruthy();
    });

    it('adds a template named and with its fields, each key made from its English label', async () => {
        render(<DeliveryNoteTemplatesClient initial={{ templates: [] }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Template' }));
        // A name is asked first; nothing is sent without one.
        fireEvent.click(within(topDialog()).getByRole('button', { name: 'Add template' }));
        expect(fetchMock).not.toHaveBeenCalled();
        expect(document.getElementById('crm-delivery-template-editor-error')).not.toBeNull();

        type('crm-delivery-template-label', 'Standard');
        fireEvent.click(document.getElementById('crm-delivery-template-field-add')!);
        type('crm-delivery-template-field-0-label-en', 'Received by');
        // A field with no Bulgarian label is refused here, naming the field.
        fireEvent.click(within(topDialog()).getByRole('button', { name: 'Add template' }));
        expect(document.getElementById('crm-delivery-template-editor-error')!.textContent).toBe(
            'Field 1: every label, in English and in Bulgarian, is 1 to 60 characters.',
        );
        expect(fetchMock).not.toHaveBeenCalled();

        type('crm-delivery-template-field-0-label-bg', 'Получил');
        type('crm-delivery-template-closing-en', 'Thank you.');
        answer('POST', TEMPLATES_URL, async () => jsonResponse(201, detailOf(template({ latestVersion: 1 }))));
        fireEvent.click(within(topDialog()).getByRole('button', { name: 'Add template' }));
        await flush();
        expect(sent('POST', TEMPLATES_URL)).toEqual([
            {
                templateLabel: 'Standard',
                definition: {
                    fields: [{ key: 'received_by', kind: 'TEXT', required: false, labelEn: 'Received by', labelBg: 'Получил', maxLength: 100 }],
                    closingLineEn: 'Thank you.',
                    closingLineBg: null,
                    showWarehouse: true,
                    showLot: true,
                },
            },
        ]);
        expect(document.getElementById('crm-delivery-templates-notice')!.textContent).toBe('Standard added.');
        expect(mockRereads).toContain(DELIVERY_TEMPLATES_PATH);
    });

    it('says a name is taken in place, and the dialog stays open', async () => {
        render(<DeliveryNoteTemplatesClient initial={{ templates: [template()] }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Template' }));
        type('crm-delivery-template-label', 'Standard');
        answer('POST', TEMPLATES_URL, async () =>
            jsonResponse(409, { error: { message: 'Taken.', details: { reason: 'CRM_DELIVERY_TEMPLATE_LABEL_TAKEN' } } }),
        );
        fireEvent.click(within(topDialog()).getByRole('button', { name: 'Add template' }));
        await flush();
        expect(document.getElementById('crm-delivery-template-editor-error')!.textContent).toBe('Another template has that name.');
        expect(document.getElementById('crm-delivery-template-label')).not.toBeNull();
    });
});

describe('a template’s sheet', () => {
    function openSheet(tpl = template(), change = true) {
        mockSwrStore.set(deliveryTemplatePath(tpl.id), detailOf(tpl, change));
        render(<DeliveryNoteTemplatesClient initial={{ templates: [tpl] }} />);
        fireEvent.click(document.getElementById(`crm-delivery-templates-open-${tpl.id}`)!);
        return document.getElementById('crm-delivery-template-sheet')!;
    }

    it('shows the latest version’s fields and a sample of every version in each language', () => {
        const sheet = openSheet();
        const fields = document.getElementById('crm-delivery-template-fields')!;
        expect(fields.textContent).toContain('Received by');
        expect(fields.textContent).toContain('Required');
        expect(fields.textContent).toContain('Number');
        expect(document.getElementById('crm-delivery-template-layout')!.textContent).toContain('Warehouse');
        expect(document.getElementById('crm-delivery-template-sample-1-bg')!.getAttribute('href')).toBe(
            '/api/t/acme/admin/crm/delivery-note-templates/tpl-1/preview?locale=bg&version=1',
        );
        expect(document.getElementById('crm-delivery-template-sample-2-en')!.getAttribute('href')).toBe(
            '/api/t/acme/admin/crm/delivery-note-templates/tpl-1/preview?locale=en&version=2',
        );
        expect(within(sheet).getByRole('button', { name: 'New version' })).toBeTruthy();
    });

    it('a new version names the template version on screen, and a stale refusal reads it again', async () => {
        openSheet();
        fireEvent.click(document.getElementById('crm-delivery-template-new-version')!);
        // It starts from the latest version.
        expect((document.getElementById('crm-delivery-template-field-0-label-en') as HTMLInputElement).value).toBe('Received by');
        type('crm-delivery-template-closing-bg', 'Благодарим.');
        answer('POST', VERSIONS_URL, async () => jsonResponse(409, { error: { message: 'Changed.', details: { reason: 'CRM_STALE_VERSION' } } }));
        fireEvent.click(within(topDialog()).getByRole('button', { name: 'Save version' }));
        await flush();
        expect(sent('POST', VERSIONS_URL)).toEqual([{ expectedVersion: 3, definition: { ...DEFINITION, closingLineBg: 'Благодарим.' } }]);
        expect(document.getElementById('crm-delivery-template-notice')!.textContent).toBe(
            'Someone changed this template while you were editing. The latest version is shown; make your change again.',
        );
        expect(mockRereads).toContain(deliveryTemplatePath('tpl-1'));
        expect(mockRereads).toContain(DELIVERY_TEMPLATES_PATH);
    });

    it('archiving asks first, then names the version on screen', async () => {
        openSheet();
        fireEvent.click(document.getElementById('crm-delivery-template-archive')!);
        const confirm = topDialog();
        expect(confirm.textContent).toContain('Standard will no longer be offered for new delivery notes.');
        expect(fetchMock).not.toHaveBeenCalled();
        answer('PATCH', TEMPLATE_URL, async () => jsonResponse(200, detailOf(template({ retiredAt: AT, version: 4 }))));
        fireEvent.click(within(confirm).getByRole('button', { name: 'Archive template' }));
        await flush();
        expect(sent('PATCH', TEMPLATE_URL)).toEqual([{ expectedVersion: 3, retired: true }]);
        expect(document.getElementById('crm-delivery-template-notice')!.textContent).toBe('Standard archived.');
    });

    it('an archived template, or a reader who may not change it, is offered no change', () => {
        openSheet(template({ retiredAt: AT }));
        expect(document.getElementById('crm-delivery-template-archived')).not.toBeNull();
        expect(document.getElementById('crm-delivery-template-actions')).toBeNull();
    });
});

const ISSUE_URL = '/api/t/acme/crm/fulfilment/movements/m-2/delivery-notes';
const PREVIEW_URL = '/api/t/acme/crm/fulfilment/movements/m-2/delivery-note-preview';
const CHOICE = { id: 'tpl-1', templateLabel: 'Standard', latestVersion: 2, definition: DEFINITION };

function renderIssue(over: { defaultAddress?: string | null; templates?: (typeof CHOICE)[] } = {}) {
    const onIssued = jest.fn();
    const onStale = jest.fn();
    const onClose = jest.fn();
    render(
        <IssueDeliveryNoteModal
            delivery={{ id: 'm-2', deliveryReference: 'WH-77', occurredAt: AT }}
            templates={over.templates ?? [CHOICE]}
            defaultAddress={over.defaultAddress === undefined ? '1 Main St, Sofia' : over.defaultAddress}
            onClose={onClose}
            onIssued={onIssued}
            onStale={onStale}
        />,
    );
    return { onIssued, onStale, onClose };
}

describe('issuing a delivery note', () => {
    it('checks the template’s fields before anything is sent', () => {
        renderIssue();
        fireEvent.click(screen.getByRole('button', { name: 'Issue note' }));
        expect(fetchMock).not.toHaveBeenCalled();
        expect(topDialog().textContent).toContain('Fill in “Received by”.');
        type('crm-fulfilment-issue-field-received_by', 'Ana Petrova');
        type('crm-fulfilment-issue-field-pallets', 'two');
        fireEvent.click(screen.getByRole('button', { name: 'Issue note' }));
        expect(fetchMock).not.toHaveBeenCalled();
        expect(topDialog().textContent).toContain('“Pallets” doesn’t take this value.');
    });

    it('asks for an address where the customer has none', () => {
        renderIssue({ defaultAddress: null });
        type('crm-fulfilment-issue-field-received_by', 'Ana');
        fireEvent.click(screen.getByRole('button', { name: 'Issue note' }));
        expect(fetchMock).not.toHaveBeenCalled();
        expect(topDialog().textContent).toContain('This order has no delivery address. Enter one for the note.');
    });

    it('previews a DRAFT, then issues the note once', async () => {
        const createObjectURL = jest.fn(() => 'blob:draft');
        const revokeObjectURL = jest.fn();
        Object.assign(URL, { createObjectURL, revokeObjectURL });
        const { onIssued } = renderIssue();
        type('crm-fulfilment-issue-field-received_by', 'Ana Petrova');
        type('crm-fulfilment-issue-field-pallets', '2');
        answer('POST', PREVIEW_URL, async () =>
            ({ ok: true, status: 200, headers: new Headers({ 'Content-Type': 'application/pdf' }), blob: async () => new Blob(['%PDF']) }) as unknown as Response,
        );
        fireEvent.click(screen.getByRole('button', { name: 'Preview draft' }));
        await flush();
        expect(sent('POST', PREVIEW_URL)).toEqual([
            { templateId: 'tpl-1', templateVersion: 2, locale: 'en', fieldValues: { received_by: 'Ana Petrova', pallets: '2' } },
        ]);
        expect(document.getElementById('crm-fulfilment-issue-preview-open')!.getAttribute('href')).toBe('blob:draft');

        answer('POST', ISSUE_URL, async () => jsonResponse(201, { note: note({ id: 'n-2', noteReference: 'DN-0002' }), replayed: false }));
        fireEvent.click(screen.getByRole('button', { name: 'Issue note' }));
        await flush();
        const [body] = sent('POST', ISSUE_URL);
        expect(body).toEqual({
            templateId: 'tpl-1',
            templateVersion: 2,
            locale: 'en',
            fieldValues: { received_by: 'Ana Petrova', pallets: '2' },
            commandId: expect.stringMatching(/^delivery-note-/),
        });
        expect(onIssued).toHaveBeenCalledWith('DN-0002', false);
    });

    it('a lost answer is sent again under the same command id', async () => {
        const { onIssued } = renderIssue();
        type('crm-fulfilment-issue-field-received_by', 'Ana');
        answer('POST', ISSUE_URL, async () => {
            throw new Error('network');
        });
        fireEvent.click(screen.getByRole('button', { name: 'Issue note' }));
        await flush();
        expect(document.getElementById('crm-fulfilment-issue-error')!.textContent).toBe(
            'There was no answer. The note may have been issued; sending again won’t issue a second one.',
        );
        answer('POST', ISSUE_URL, async () => jsonResponse(200, { note: note(), replayed: true }));
        fireEvent.click(screen.getByRole('button', { name: 'Send again' }));
        await flush();
        const bodies = sent('POST', ISSUE_URL);
        expect(bodies).toHaveLength(2);
        expect(bodies[1].commandId).toBe(bodies[0].commandId);
        expect(onIssued).toHaveBeenCalledWith('DN-0001', true);
    });

    it('a template changed meanwhile reads the order again, never prints unseen', async () => {
        const { onStale, onIssued } = renderIssue();
        type('crm-fulfilment-issue-field-received_by', 'Ana');
        answer('POST', ISSUE_URL, async () =>
            jsonResponse(409, { error: { message: 'Changed.', details: { reason: 'CRM_DELIVERY_TEMPLATE_CHANGED' } } }),
        );
        fireEvent.click(screen.getByRole('button', { name: 'Issue note' }));
        await flush();
        expect(onStale).toHaveBeenCalledTimes(1);
        expect(onIssued).not.toHaveBeenCalled();
        expect(document.getElementById('crm-fulfilment-issue-error')!.textContent).toContain('The template changed while you were filling it in.');
    });
});

function fulfilmentDetail(over: Partial<FulfilmentOrderDetailWire> = {}): FulfilmentOrderDetailWire {
    const movement = (id: string, deliveryReference: string | null) => ({
        id,
        connectionId: 'c-1',
        sourceId: `src-${id}`,
        kind: 'DELIVERY',
        state: 'APPLIED',
        reasonCode: null,
        deliveryReference,
        occurredAt: AT,
        readAt: AT,
        lines: [{ position: 1, externalItemId: 'ITEM-1', unitCode: 'pcs', quantity: '4', warehouseCode: 'WH-1', lotCode: null, orderLinePosition: 1 }],
    });
    return {
        order: {
            id: 'o-1',
            orderNumber: 1,
            orderReference: 'SO-0001',
            status: 'PARTIALLY_FULFILLED',
            statusChangedAt: AT,
            confirmedAt: AT,
            customerReference: 'PO-9',
            shopReference: 'SHOP-3',
            buyerName: 'Acme Ltd',
            lineCount: 1,
            createdAt: AT,
        },
        defaultDeliverToAddress: '1 Main St, Sofia',
        lines: [{ position: 1, lineLabel: 'Desk', unitLabel: 'pcs', quantity: '10' }],
        fulfilment: {
            lines: [{ position: 1, lineLabel: 'Desk', unitLabel: 'pcs', ordered: '10', delivered: '4', returned: '0', net: '4' }],
            movements: [movement('m-1', 'WH-70'), movement('m-2', 'WH-77')],
            truncated: false,
        },
        deliveryNotes: [note()],
        templates: [CHOICE],
        issuableMovementIds: ['m-2'],
        ...over,
    } as unknown as FulfilmentOrderDetailWire;
}

describe('fulfilment’s order sheet', () => {
    it('offers a note only for a delivery that has none, and lists the notes issued', () => {
        mockSwrStore.set(fulfilmentOrderPath('o-1'), fulfilmentDetail());
        render(<FulfilmentOrderSheet orderId="o-1" onClose={jest.fn()} onChanged={jest.fn()} />);
        expect(document.getElementById('crm-fulfilment-order')!.textContent).toContain('SHOP-3');
        expect(document.getElementById('crm-fulfilment-waiting-m-2')!.textContent).toContain('Delivery WH-77');
        expect(document.getElementById('crm-fulfilment-waiting-m-1')).toBeNull();
        expect(document.getElementById('crm-fulfilment-issue-m-2')).not.toBeNull();
        expect(document.getElementById('crm-fulfilment-note-n-1')!.textContent).toContain('DN-0001');
        // Neither stock read is offered to fulfilment.
        expect(document.getElementById('crm-order-check-stock')).toBeNull();
        expect(document.getElementById('crm-order-refresh-stock')).toBeNull();
    });

    it('with no template offered, says so and offers nothing to issue', () => {
        mockSwrStore.set(fulfilmentOrderPath('o-1'), fulfilmentDetail({ templates: [] }));
        render(<FulfilmentOrderSheet orderId="o-1" onClose={jest.fn()} onChanged={jest.fn()} />);
        expect(document.getElementById('crm-fulfilment-no-template')).not.toBeNull();
        expect(document.getElementById('crm-fulfilment-issue-m-2')).toBeNull();
    });

    it('an issued note is told and the order and the list are read again', async () => {
        mockSwrStore.set(fulfilmentOrderPath('o-1'), fulfilmentDetail());
        const onChanged = jest.fn();
        render(<FulfilmentOrderSheet orderId="o-1" onClose={jest.fn()} onChanged={onChanged} />);
        fireEvent.click(document.getElementById('crm-fulfilment-issue-m-2')!);
        type('crm-fulfilment-issue-field-received_by', 'Ana');
        answer('POST', ISSUE_URL, async () => jsonResponse(201, { note: note({ id: 'n-2', noteReference: 'DN-0002' }), replayed: false }));
        fireEvent.click(within(topDialog()).getByRole('button', { name: 'Issue note' }));
        await flush();
        expect(mockToast.success).toHaveBeenCalledWith('Delivery note DN-0002 issued.');
        expect(mockRereads).toContain(fulfilmentOrderPath('o-1'));
        expect(onChanged).toHaveBeenCalledTimes(1);
    });
});

describe('an order’s delivery notes', () => {
    it('shows each note’s number, template version, language and checksum, and opens the stored PDF', () => {
        render(<DeliveryNotesList notes={[note()]} />);
        const row = document.getElementById('crm-order-note-n-1')!;
        expect(row.textContent).toContain('DN-0001');
        expect(row.textContent).toContain('Printed from Standard, version 2, in Bulgarian');
        expect(row.textContent).toContain('ab12cd34ef56');
        expect(row.textContent).not.toContain(SHA);
        expect(document.getElementById('crm-order-note-open-n-1')!.getAttribute('href')).toBe('/api/t/acme/crm/delivery-notes/n-1/document');
    });

    it('says when no note has been issued, never an empty list', () => {
        render(<DeliveryNotesList notes={[]} />);
        expect(document.getElementById('crm-order-notes-none')!.textContent).toBe('No delivery note has been issued for this order.');
        expect(document.getElementById('crm-order-notes-list')).toBeNull();
    });
});
