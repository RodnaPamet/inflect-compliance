/**
 * ERP's customers and suppliers, rendered.
 *
 *   1. The list warns about a customer without an address, and offers adding
 *      one only to somebody who may; without books it points at setting them up.
 *   2. One form writes the record, then its address; when only the address
 *      failed, it stays open on the address and never writes the record twice.
 *   3. A lost answer is looked for before the record is asked for again.
 *   4. A number another record holds is said with what to do about it.
 *   5. The sheet changes, archives, and ends or adds a number as the API takes it.
 */
import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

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
    usePathname: () => '/t/acme/erp/customers',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme' };
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => (path: string) => `/t/acme${path}`,
        useTenantApiUrl: () => apiUrl,
    };
});

const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));

const mockSwrStore = new Map<string, unknown>();
const mockMutate = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => ({
        data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
        error: undefined, isLoading: false, isValidating: false,
        mutate: () => { mockMutate(path); return Promise.resolve(); },
    }),
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({ id, options, selected, setSelected }: {
        id: string; options?: Array<{ value: string; label: string }>; selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
    }) => (
        <select data-testid={id} value={selected?.value ?? '__none'} onChange={(e) => setSelected((options ?? []).find((o) => o.value === e.target.value) ?? null)}>
            <option value="__none">—</option>
            {(options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
    ),
}));

jest.mock('@/components/ui/date-picker/date-picker', () => ({
    DatePicker: ({ id, onChange }: { id: string; onChange: (d: Date | null) => void }) => (
        <input data-testid={id} onChange={(e) => onChange(e.target.value ? new Date(`${e.target.value}T00:00:00`) : null)} />
    ),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { PartiesClient } from '@/app/t/[tenantSlug]/(app)/erp/_parties/PartiesClient';
import { PartyFormModal } from '@/app/t/[tenantSlug]/(app)/erp/_parties/PartyFormModal';
import { PartySheet } from '@/app/t/[tenantSlug]/(app)/erp/_parties/PartySheet';
import { partyListPath, type PartyRole, type PartyRow } from '@/lib/erp/parties-ui';
import { saftPartyPath } from '@/lib/erp/saft/saft-ui';

const row = (over: Partial<PartyRow> = {}): PartyRow => ({
    id: 'c1', legalName: 'Borovets Ltd', partyKind: 'COMPANY', countryCode: 'BG', currency: 'EUR', status: 'ACTIVE', version: 4,
    createdAt: new Date().toISOString(), facts: { vatNumber: 'BG201234567', companyNumber: '201234567', hasAddress: false }, ...over,
});
const NUMBER = {
    id: 'r1', registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '201234567', validFrom: '2027-01-01T00:00:00.000Z', validTo: null,
};
const ADDRESS = { street: 'Vitosha', number: '1', detail: null, building: null, city: 'Sofia', postalCode: '1000', region: null, country: 'BG' };

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const refused = (reason: string, details: Record<string, unknown> = {}, status = 409) =>
    respond(status, { error: { code: 'CONFLICT', message: 'Refused.', details: { reason, ...details } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    mockMutate.mockClear();
    mockToast.success.mockClear();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

const sent = (call = 0) => {
    const init = fetchMock.mock.calls[call][1] as RequestInit;
    return { url: String(fetchMock.mock.calls[call][0]), method: init.method, body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null };
};
const el = (id: string) => document.getElementById(id) as HTMLElement;
const press = async (id: string) => { await act(async () => { fireEvent.click(el(id)); }); };
const type = (id: string, value: string) => fireEvent.change(el(id), { target: { value } });
const choose = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });

describe('the list', () => {
    const show = (over: Partial<React.ComponentProps<typeof PartiesClient>> = {}) =>
        render(
            <PartiesClient
                role="CUSTOMER" books={[{ id: 'b1', code: 'MAIN', entityLabel: 'Us Ltd' }]} initialBookId="b1" initialPeriods={[{ periodCode: '2027-01' }]}
                initial={{ items: [row()], nextCursor: null }} initialPath={partyListPath('CUSTOMER', { bookId: 'b1' })} serverFilters={{}} initialOpenId={null}
                today="2027-01-15" canManage canAddress {...over}
            />,
        );

    it('shows who they are, warns about a missing address and offers a new one', () => {
        show();
        expect(screen.getByText('Borovets Ltd')).toBeInTheDocument();
        expect(screen.getByText('BG201234567')).toBeInTheDocument();
        expect(screen.getByText(/Bulgaria/)).toBeInTheDocument();
        expect(screen.getByText('Address missing')).toBeInTheDocument();
        expect(el('erp-customers-new')).toHaveTextContent('Customer');
    });

    it('offers no new record to somebody who may not write one', () => {
        show({ canManage: false });
        expect(el('erp-customers-new')).toBeNull();
    });

    it('says what comes first when the list is empty', () => {
        show({ initial: { items: [], nextCursor: null } });
        expect(screen.getByText('No customers yet')).toBeInTheDocument();
    });

    it('points at the set-up when there are no books', () => {
        show({ books: [], initialBookId: null, initialPeriods: [], initial: { items: [], nextCursor: null }, initialPath: partyListPath('CUSTOMER', {}) });
        expect(el('erp-customers-new')).toBeNull();
        expect(screen.getByRole('link', { name: 'Set up your books' })).toHaveAttribute('href', '/t/acme/erp/setup');
    });
});

describe('the form', () => {
    const open = (role: PartyRole) => {
        const onDone = jest.fn();
        const onClose = jest.fn();
        render(<PartyFormModal partyKind={role} bookId="b1" bookFirstDay="2027-01-01" onClose={onClose} onDone={onDone} />);
        return { onDone, onClose };
    };
    const written = row();

    it('writes a Bulgarian customer with its numbers and then its address', async () => {
        const { onDone } = open('CUSTOMER');
        fetchMock.mockReturnValueOnce(respond(201, written)).mockReturnValueOnce(respond(200, {}));
        type('erp-new-customer-name', 'Borovets Ltd');
        type('erp-new-customer-company-number', '201234567');
        expect(el('erp-new-customer-vat-number')).toHaveValue('BG201234567');
        type('erp-new-customer-street', 'Vitosha 1');
        type('erp-new-customer-city', 'Sofia');
        type('erp-new-customer-postal-code', '1000');
        await press('erp-new-customer-confirm');
        expect(sent(0)).toEqual({
            url: '/api/t/acme/erp/customers', method: 'POST',
            body: {
                legalName: 'Borovets Ltd', partyKind: 'COMPANY', countryCode: 'BG',
                registrations: [
                    { registrationKind: 'COMPANY', countryCode: 'BG', registrationNumber: '201234567', validFrom: '2027-01-01' },
                    { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: 'BG201234567', validFrom: '2027-01-01' },
                ],
            },
        });
        expect(sent(1)).toEqual({
            url: '/api/t/acme/erp/filings/saft/parties/c1', method: 'PUT',
            body: {
                bookId: 'b1', partyKind: 'CUSTOMER', expectedRevision: 0,
                details: {
                    address: { ...ADDRESS, street: 'Vitosha 1', number: null },
                    identifier: { kind: 'FROM_RECORD', value: null }, related: false,
                },
            },
        });
        expect(onDone).toHaveBeenCalledWith(written);
    });

    it('stays on the address when only that failed, and does not write the customer again', async () => {
        const { onDone, onClose } = open('CUSTOMER');
        fetchMock
            .mockReturnValueOnce(respond(201, written))
            .mockReturnValueOnce(refused('ERP_FIELD_INVALID', { field: 'address.city' }, 400))
            .mockReturnValueOnce(respond(200, {}));
        type('erp-new-customer-name', 'Borovets Ltd');
        fireEvent.click(el('erp-new-customer-vat-registered'));
        type('erp-new-customer-city', 'Sofia');
        await press('erp-new-customer-confirm');
        expect(el('erp-new-customer-saved')).toHaveTextContent('The customer Borovets Ltd is saved, but the address is not yet.');
        expect(screen.getByText('Write the town.')).toBeInTheDocument();
        expect(el('erp-new-customer-name')).toBeNull();
        expect(onDone).not.toHaveBeenCalled();
        type('erp-new-customer-city', 'Plovdiv');
        await press('erp-new-customer-confirm');
        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(sent(2).url).toBe('/api/t/acme/erp/filings/saft/parties/c1');
        expect(onDone).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
    });

    it('hands the saved customer on when it is left without an address', async () => {
        const { onDone, onClose } = open('CUSTOMER');
        fetchMock.mockReturnValueOnce(respond(201, written)).mockReturnValueOnce(respond(503, {}));
        type('erp-new-customer-name', 'Borovets Ltd');
        fireEvent.click(el('erp-new-customer-vat-registered'));
        type('erp-new-customer-city', 'Sofia');
        await press('erp-new-customer-confirm');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Finish without an address' })); });
        expect(onDone).toHaveBeenCalledWith(written);
        expect(onClose).not.toHaveBeenCalled();
    });

    it('looks for the record before it asks for it again after a lost answer', async () => {
        const { onDone } = open('CUSTOMER');
        fetchMock.mockRejectedValueOnce(new TypeError('network')).mockReturnValueOnce(respond(200, { items: [written], nextCursor: null }));
        type('erp-new-customer-name', 'Borovets Ltd');
        fireEvent.click(el('erp-new-customer-vat-registered'));
        await press('erp-new-customer-confirm');
        expect(el('erp-new-customer-error')).not.toBeNull();
        expect(onDone).not.toHaveBeenCalled();
        await press('erp-new-customer-confirm');
        expect(sent(1)).toMatchObject({ url: '/api/t/acme/erp/customers?q=Borovets+Ltd&limit=50', method: 'GET' });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(onDone).toHaveBeenCalledWith(written);
    });

    it('sends nothing while something is missing', async () => {
        open('CUSTOMER');
        await press('erp-new-customer-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        expect(screen.getByText('Write the name.')).toBeInTheDocument();
        expect(screen.getByText(/Write the VAT number, or turn off/)).toBeInTheDocument();
    });

    it('says that a supplier holds the number, and what to do', async () => {
        open('CUSTOMER');
        fetchMock.mockReturnValueOnce(refused('ERP_TAX_REGISTRATION_TAKEN', { customerId: null, supplierId: 's1' }));
        type('erp-new-customer-name', 'Borovets Ltd');
        type('erp-new-customer-company-number', '201234567');
        await press('erp-new-customer-confirm');
        expect(el('erp-new-customer-error')).toHaveTextContent(/One of your suppliers already has this number.*save the customer without the number/);
        expect(el('erp-new-customer-name')).toHaveValue('Borovets Ltd');
    });

    it('asks which company a supplier is when the vendor register has one of its name', async () => {
        const { onDone } = open('SUPPLIER');
        const supplier = row({ id: 's1', legalName: 'Hosting GmbH', countryCode: 'DE' });
        fetchMock.mockReturnValueOnce(refused('ERP_SUPPLIER_VENDOR_MATCH', { vendorIds: ['v1'] })).mockReturnValueOnce(respond(201, supplier));
        type('erp-new-supplier-name', 'Hosting GmbH');
        choose('erp-new-supplier-country', 'DE');
        type('erp-new-supplier-vat-number', '811569869');
        type('erp-new-supplier-terms', '14');
        await press('erp-new-supplier-confirm');
        await press('erp-new-supplier-confirm');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        choose('erp-new-supplier-vendor', 'SAME');
        await press('erp-new-supplier-confirm');
        expect(sent(1).body).toEqual({
            legalName: 'Hosting GmbH', partyKind: 'COMPANY', countryCode: 'DE', paymentTermsDays: 14, vendorId: 'v1',
            registrations: [{ registrationKind: 'VAT', countryCode: 'DE', registrationNumber: 'DE811569869', validFrom: '2027-01-01' }],
        });
        expect(onDone).toHaveBeenCalledWith(supplier);
    });
});

describe('the sheet', () => {
    const open = (over: { canManage?: boolean; canAddress?: boolean; registrations?: unknown[]; details?: unknown } = {}) => {
        mockSwrStore.set('/erp/customers/c1', { customer: row(), registrations: over.registrations ?? [NUMBER] });
        mockSwrStore.set(saftPartyPath('b1', 'CUSTOMER', 'c1'), {
            partyId: 'c1', legalName: 'Borovets Ltd', countryCode: 'BG', revision: over.details ? 2 : 0, details: over.details ?? null, can: { edit: true },
        });
        const onChanged = jest.fn();
        render(
            <PartySheet
                role="CUSTOMER" partyId="c1" bookId="b1" bookFirstDay="2027-01-01" today="2027-01-15" canManage={over.canManage ?? true}
                canAddress={over.canAddress ?? true} onClose={jest.fn()} onChanged={onChanged}
            />,
        );
        return onChanged;
    };

    it('shows the numbers and what a missing address stops', () => {
        open();
        expect(screen.getByText('BG201234567')).toBeInTheDocument();
        expect(el('erp-customer-sheet-no-address')).toHaveTextContent('An invoice cannot be issued to this customer until there is one.');
    });

    it('offers nothing to somebody who may only read', () => {
        open({ canManage: false, canAddress: false });
        for (const id of ['edit', 'status', 'address-edit', 'number-add', 'end-r1']) expect(el(`erp-customer-sheet-${id}`)).toBeNull();
    });

    it('sends only what was changed, over the version on screen', async () => {
        const onChanged = open();
        fetchMock.mockReturnValueOnce(respond(200, row({ version: 5 })));
        await press('erp-customer-sheet-edit');
        type('erp-party-edit-name', 'Borovets AD');
        await press('erp-party-edit-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/customers/c1', method: 'PATCH', body: { expectedVersion: 4, legalName: 'Borovets AD' } });
        expect(onChanged).toHaveBeenCalled();
    });

    it('archives', async () => {
        open();
        fetchMock.mockReturnValueOnce(respond(200, row({ status: 'ARCHIVED' })));
        await press('erp-customer-sheet-status');
        await press('erp-party-status-confirm');
        expect(sent().body).toEqual({ expectedVersion: 4, status: 'ARCHIVED' });
    });

    it('changes the address and keeps the rest of the record as it was read', async () => {
        const identifier = { kind: 'PERSON_BG', value: '******1234' };
        open({ details: { address: ADDRESS, identifier, related: true } });
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press('erp-customer-sheet-address-edit');
        type('erp-party-address-part-street', 'Rakovski');
        await press('erp-party-address-confirm');
        expect(sent()).toEqual({
            url: '/api/t/acme/erp/filings/saft/parties/c1', method: 'PUT',
            body: { bookId: 'b1', partyKind: 'CUSTOMER', expectedRevision: 2, details: { address: { ...ADDRESS, street: 'Rakovski' }, identifier, related: true } },
        });
    });

    it('ends a number on the day chosen', async () => {
        open();
        fetchMock.mockReturnValueOnce(respond(200, {}));
        await press('erp-customer-sheet-end-r1');
        choose('erp-party-number-end-day', '2027-01-10');
        await press('erp-party-number-end-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/registrations/r1/end', method: 'POST', body: { validTo: '2027-01-10' } });
    });

    it('adds the next number from the day after the last one ended', async () => {
        open({ registrations: [{ ...NUMBER, validTo: '2027-01-31T00:00:00.000Z' }] });
        fetchMock.mockReturnValueOnce(respond(201, {}));
        await press('erp-customer-sheet-number-add');
        type('erp-party-number-add-number', 'BG301234567');
        await press('erp-party-number-add-confirm');
        expect(sent()).toEqual({
            url: '/api/t/acme/erp/customers/c1/registrations', method: 'POST',
            body: { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: 'BG301234567', validFrom: '2027-02-01' },
        });
    });
});
