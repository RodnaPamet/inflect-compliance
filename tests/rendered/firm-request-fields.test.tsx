/**
 * Infleqt Audit 4Ug (#6450) — the audit firm's three request fields (owner
 * decisions 124-127), on the screens.
 *
 *   - the firm's settings card: an owner or admin names a field and keeps its
 *     list (one request per change, the server's answer adopted); staff read
 *     only; a retired value is marked and offered Restore;
 *   - the form's Fields section: one picker per named field, none for a firm
 *     with none; a retired value the request holds is still offered, marked;
 *     a new request sends every named slot, an edit only what changed;
 *   - the request list: a column and a filter per named field, from the rows;
 *     the client's list shows the values under the title.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ orgSlug: 'firm' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/org/firm/settings',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/org-context-provider', () => ({
    useOrgApiUrl: () => (path: string) => `/api/org/firm${path}`,
}));
const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => toast,
}));

import { FirmRequestFieldsCard, type FirmRequestFieldsPayload } from '@/app/org/[orgSlug]/(app)/settings/FirmRequestFieldsCard';
import {
    RequestFormFirmFields,
    firmFieldOptions,
    firmFieldsBody,
    NO_FIRM_FIELD_PICKS,
} from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormFirmFields';
import { filterRequests, firmFieldFilters } from '@/app/t/[tenantSlug]/(app)/audits/requests/RequestsClient';
import { FirmFieldsLine } from '@/components/evidence-requests/RequestGroups';
import type { EvidenceRequestRow } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/request-types';
import type { FirmFieldDefinition } from '@/lib/audit-evidence-requests/firm-fields-shape';
import en from '../../messages/en.json';

const m = en.org.settings.requestFields;

const FIELDS: FirmFieldDefinition[] = [
    {
        slot: 1,
        fieldId: 'f-1',
        name: 'Area',
        values: [
            { id: 'v-inv', label: 'Inventory', retired: false },
            { id: 'v-old', label: 'Old area', retired: true },
        ],
    },
    { slot: 2, fieldId: 'f-2', name: 'Line', values: [{ id: 'v-stock', label: 'Stock', retired: false }] },
    { slot: 3, fieldId: null, name: null, values: [] },
];

beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ fields: FIELDS, canManage: true }),
    })) as unknown as typeof fetch;
});
afterEach(cleanup);

describe('FirmRequestFieldsCard', () => {
    const payload = (canManage: boolean): FirmRequestFieldsPayload => ({ fields: FIELDS, canManage });

    it('names a field with one PUT and adds a value with one POST', async () => {
        render(<FirmRequestFieldsCard initial={payload(true)} />);
        fireEvent.change(document.getElementById('org-request-field-3-name')!, { target: { value: 'Assertion' } });
        await act(async () => {
            fireEvent.click(document.getElementById('org-request-field-3-save-name')!);
        });
        expect(global.fetch).toHaveBeenCalledWith(
            '/api/org/firm/request-fields/3',
            expect.objectContaining({ method: 'PUT', body: JSON.stringify({ name: 'Assertion' }) }),
        );
        fireEvent.change(document.getElementById('org-request-field-1-new-value')!, { target: { value: 'Payroll' } });
        await act(async () => {
            fireEvent.click(document.getElementById('org-request-field-1-add-value')!);
        });
        expect(global.fetch).toHaveBeenLastCalledWith(
            '/api/org/firm/request-fields/1',
            expect.objectContaining({ method: 'POST', body: JSON.stringify({ label: 'Payroll' }) }),
        );
    });

    it('marks a retired value and offers Restore; a live one Rename and Retire', async () => {
        render(<FirmRequestFieldsCard initial={payload(true)} />);
        expect(document.getElementById('org-request-field-1-value-v-old-restore')).not.toBeNull();
        expect(document.getElementById('org-request-field-1-value-v-old-rename')).toBeNull();
        expect(screen.getByText(m.retired)).toBeInTheDocument();
        await act(async () => {
            fireEvent.click(document.getElementById('org-request-field-1-value-v-inv-retire')!);
        });
        expect(global.fetch).toHaveBeenCalledWith(
            '/api/org/firm/request-fields/values/v-inv',
            expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ retired: true }) }),
        );
    });

    it('shows staff the names and values, and nothing to change', () => {
        render(<FirmRequestFieldsCard initial={payload(false)} />);
        expect(screen.getByText(m.readOnly)).toBeInTheDocument();
        expect(screen.getByText('Inventory')).toBeInTheDocument();
        expect(document.getElementById('org-request-field-1-name')).toBeNull();
        expect(document.getElementById('org-request-field-1-add-value')).toBeNull();
        expect(document.getElementById('org-request-field-1-value-v-inv-retire')).toBeNull();
    });

    it('says why a refused change was refused, and keeps what it shows', async () => {
        global.fetch = jest.fn(async () => ({
            ok: false,
            status: 409,
            json: async () => ({ error: { message: 'This field already has a value with that name.' } }),
        })) as unknown as typeof fetch;
        render(<FirmRequestFieldsCard initial={payload(true)} />);
        fireEvent.change(document.getElementById('org-request-field-1-new-value')!, { target: { value: 'inventory' } });
        await act(async () => {
            fireEvent.click(document.getElementById('org-request-field-1-add-value')!);
        });
        expect(toast.error).toHaveBeenCalledWith('This field already has a value with that name.');
        expect(screen.getByText('Inventory')).toBeInTheDocument();
    });
});

describe('the form’s Fields section', () => {
    it('draws nothing for a firm with no named field', () => {
        const { container } = render(
            <RequestFormFirmFields fields={[FIELDS[2]]} picks={NO_FIRM_FIELD_PICKS} onChange={jest.fn()} />,
        );
        expect(container).toBeEmptyDOMElement();
    });

    it('draws one picker per named field', () => {
        render(<RequestFormFirmFields fields={FIELDS} picks={NO_FIRM_FIELD_PICKS} onChange={jest.fn()} />);
        expect(document.getElementById('evidence-request-firm-field-1')).not.toBeNull();
        expect(document.getElementById('evidence-request-firm-field-2')).not.toBeNull();
        expect(document.getElementById('evidence-request-firm-field-3')).toBeNull();
    });

    it('offers live values, plus a retired one only while the request holds it', () => {
        const retired = (l: string) => `${l} (retired)`;
        expect(firmFieldOptions(FIELDS[0], '', '—', retired).map((o) => o.value)).toEqual(['', 'v-inv']);
        expect(firmFieldOptions(FIELDS[0], 'v-old', '—', retired).map((o) => o.label)).toEqual([
            '—',
            'Inventory',
            'Old area (retired)',
        ]);
    });

    it('sends every named slot on a new request, only what changed on an edit', () => {
        const picks = { '1': 'v-inv', '2': '', '3': '' };
        expect(firmFieldsBody(FIELDS, picks, null)).toEqual({ '1': 'v-inv', '2': null });
        expect(firmFieldsBody(FIELDS, picks, { '1': 'v-inv', '2': 'v-stock', '3': '' })).toEqual({ '2': null });
        expect(firmFieldsBody(FIELDS, picks, picks)).toBeUndefined();
    });
});

describe('the request list', () => {
    const row = (id: string, area: string | null, lineValue: string | null): EvidenceRequestRow =>
        ({
            id,
            auditId: 'a-1',
            auditTitle: 'FY2026',
            number: 1,
            label: `R-${id}`,
            title: id,
            description: null,
            status: 'OPEN',
            requesters: [],
            requestees: [],
            overdue: false,
            firmFields: [
                { slot: 1, name: 'Area', value: area ? { id: `v-${area}`, label: area } : null },
                { slot: 2, name: 'Line', value: lineValue ? { id: `v-${lineValue}`, label: lineValue } : null },
            ],
        }) as unknown as EvidenceRequestRow;
    const rows = [row('one', 'Inventory', 'Stock'), row('two', 'Revenue', null), row('three', null, null)];

    it('offers a filter per named field, with the values the rows hold', () => {
        expect(firmFieldFilters(rows)).toEqual([
            {
                slot: 1,
                name: 'Area',
                values: [
                    { id: 'v-Inventory', label: 'Inventory' },
                    { id: 'v-Revenue', label: 'Revenue' },
                ],
            },
            { slot: 2, name: 'Line', values: [{ id: 'v-Stock', label: 'Stock' }] },
        ]);
    });

    it('narrows by a field value, and by two fields together', () => {
        expect(filterRequests(rows, { field1: ['v-Inventory', 'v-Revenue'] }, '', 'me').map((r) => r.id)).toEqual(['one', 'two']);
        expect(filterRequests(rows, { field1: ['v-Inventory'], field2: ['v-Stock'] }, '', 'me').map((r) => r.id)).toEqual(['one']);
    });

    it('the client’s list shows the set values under the title', () => {
        render(<FirmFieldsLine fields={rows[0].firmFields} />);
        expect(screen.getByTestId('request-firm-fields')).toHaveTextContent('Area: Inventory · Line: Stock');
        cleanup();
        const { container } = render(<FirmFieldsLine fields={rows[2].firmFields} />);
        expect(container).toBeEmptyDOMElement();
    });
});
