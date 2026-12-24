/**
 * The PM module's settings, Equipment library (Islestone module A34c; Islestone's
 * `tests/rendered/electrical-equipment.test.tsx`, sub-phase 4.6b, same licensor;
 * its owner decisions 413, 567 and 568), in English and Bulgarian: the entries
 * listed, one added with its typed values and remark (a decimal comma read,
 * nothing sent while a value is refused), one changed on the version it read, a
 * name that differs by its capitals alone answered with the entry it meets, a CSV
 * previewed with the server's own parser and imported, and no write offered to a
 * reader.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/pm/electrical-equipment',
    useSearchParams: () => new URLSearchParams(),
}));

import { ElectricalEquipmentSettings } from '@/components/pm/settings/ElectricalEquipmentSettings';
import { getPermissionsForRole } from '@/lib/permissions';
import { TenantProvider } from '@/lib/tenant-context-provider';

const SUMMARY = { id: 'eq1', kind: 'pv-module', manufacturer: 'Example Solar', model: 'ES-440', version: 3, updatedAt: '2026-12-01T00:00:00.000Z' };
const ENTRY = { ...SUMMARY, values: { pmaxWp: 440, vocV: 49.5, iscA: 11.2 }, remark: 'Order through the depot' };
const LIST = { entries: [SUMMARY, { ...SUMMARY, id: 'eq2', kind: 'inverter', manufacturer: 'Acme', model: 'INV-5' }], limit: 2000 };
const NONE = { entries: [], limit: 2000 };

interface Call {
    method: string;
    path: string;
    body: unknown;
    ifMatch: string | null;
}
type Answers = Record<string, { status?: number; body: unknown }>;
function installFetch(answers: Answers): Call[] {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace(/^.*\/api\/t\/acme/, '');
        const method = init?.method ?? 'GET';
        calls.push({ method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, ifMatch: new Headers(init?.headers).get('If-Match') });
        const { status = 200, body } = answers[`${method} ${path}`] ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: `no answer for ${method} ${path}` } } };
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: path, headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return calls;
}
const sent = (calls: Call[], method: string) => calls.filter((c) => c.method === method);

function renderPage(canManage = true) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <TenantProvider
                value={{
                    userId: 'u-ana',
                    tenantId: 't-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role: 'ADMIN',
                    membershipRole: 'ADMIN',
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: true },
                    appPermissions: getPermissionsForRole('ADMIN'),
                    modules: { processCanvas: false, pm: true },
                }}
            >
                <main>
                    <ElectricalEquipmentSettings canManage={canManage} />
                </main>
                <Toaster />
            </TenantProvider>
        </SWRConfig>,
    );
}

beforeEach(() => {
    mockLocale = 'en';
});

describe('Settings, Equipment library', () => {
    it.each([
        ['en', 'Equipment library', 'PV module'],
        ['bg', 'Библиотека с оборудване', 'Фотоволтаичен модул'],
    ] as const)('lists the entries in %s, with no axe violations', async (locale, title, kind) => {
        mockLocale = locale;
        installFetch({ 'GET /pm/electrical-equipment': { body: LIST } });
        const { container } = renderPage();
        expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
        const table = await screen.findByTestId('pm-settings-equipment-table');
        await within(table).findByText('Example Solar');
        expect(within(table).getByText('INV-5')).toBeInTheDocument();
        expect(within(table).getByText(kind)).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('adds an entry with its typed values, a decimal comma read, and sends nothing while a value is refused', async () => {
        const calls = installFetch({ 'GET /pm/electrical-equipment': { body: NONE }, 'POST /pm/electrical-equipment': { status: 201, body: ENTRY } });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'Equipment' }));
        const dialog = await screen.findByRole('dialog');
        const type = (label: string | RegExp, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
        type(/^Manufacturer/, 'Example Solar');
        type(/^Model/, 'ES-440');
        type('Maximum power (STC) (Wp)', '5000');
        type('Open-circuit voltage (V)', '49,5');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add equipment' }));
        expect(await within(dialog).findByText('Between 0 and 2000 Wp.')).toBeInTheDocument();
        expect(sent(calls, 'POST')).toEqual([]);

        type('Maximum power (STC) (Wp)', '440');
        type('Remark', ' Spare stock ');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add equipment' }));
        await waitFor(() => expect(sent(calls, 'POST')).toHaveLength(1));
        expect(sent(calls, 'POST')[0]!.body).toEqual({ kind: 'pv-module', manufacturer: 'Example Solar', model: 'ES-440', values: { pmaxWp: 440, vocV: 49.5 }, remark: 'Spare stock' });
    });

    it('changes an entry on the version it read', async () => {
        const calls = installFetch({
            'GET /pm/electrical-equipment': { body: LIST },
            'GET /pm/electrical-equipment/eq1': { body: ENTRY },
            'PATCH /pm/electrical-equipment/eq1': { body: { ...ENTRY, version: 4 } },
        });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'Edit Example Solar ES-440' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByLabelText('Short-circuit current (A)')).toHaveValue('11.2');
        expect(within(dialog).getByLabelText('Remark')).toHaveValue('Order through the depot');
        expect(within(dialog).getByText("Kind: PV module. An entry's kind cannot change.")).toBeInTheDocument();
        fireEvent.change(within(dialog).getByLabelText('Short-circuit current (A)'), { target: { value: '' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(sent(calls, 'PATCH')).toHaveLength(1));
        expect(sent(calls, 'PATCH')[0]).toMatchObject({
            ifMatch: '"3"',
            body: { manufacturer: 'Example Solar', model: 'ES-440', values: { pmaxWp: 440, vocV: 49.5 }, remark: 'Order through the depot' },
        });
    });

    it('names the entry a new one meets when only the capitals differ', async () => {
        installFetch({
            'GET /pm/electrical-equipment': { body: LIST },
            'POST /pm/electrical-equipment': {
                status: 409,
                body: {
                    error: {
                        code: 'CONFLICT',
                        message: 'The library already holds that manufacturer and model, spelled with other capitals.',
                        details: { reason: 'EQUIPMENT_EXISTS_IGNORING_CASE', existing: { id: 'eq1', manufacturer: 'Example Solar', model: 'ES-440' } },
                    },
                },
            },
        });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'Equipment' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText(/^Manufacturer/), { target: { value: 'EXAMPLE SOLAR' } });
        fireEvent.change(within(dialog).getByLabelText(/^Model/), { target: { value: 'es-440' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add equipment' }));
        expect(await within(dialog).findByText(/already holds Example Solar ES-440, spelled with other capitals/)).toBeInTheDocument();
    });

    it('previews a CSV with every problem named, then imports a clean one', async () => {
        const calls = installFetch({ 'GET /pm/electrical-equipment': { body: NONE }, 'POST /pm/electrical-equipment/import': { body: { created: 2, updated: 0 } } });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'Import CSV' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByTestId('pm-equipment-import-header')).toHaveTextContent(/^manufacturer,model,pmaxWp,/);
        const text = within(dialog).getByLabelText('Or paste the list');
        fireEvent.change(text, { target: { value: 'manufacturer,model,pmaxWp\nA,B,9999' } });
        expect(within(dialog).getByText('Line 2, pmaxWp: outside its bounds')).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
        expect(await within(dialog).findByText('Fix the listed problems first.')).toBeInTheDocument();
        expect(sent(calls, 'POST')).toEqual([]);

        const csv = 'manufacturer;model;pmaxWp\nA;B;440\nA;C;450';
        fireEvent.change(text, { target: { value: csv } });
        expect(within(dialog).getByTestId('pm-equipment-import-ready')).toHaveTextContent('2 rows ready to import.');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
        await waitFor(() => expect(sent(calls, 'POST')).toHaveLength(1));
        expect(sent(calls, 'POST')[0]!.body).toEqual({ kind: 'pv-module', csv });
    });

    it('reads a chosen file into the list', async () => {
        installFetch({ 'GET /pm/electrical-equipment': { body: NONE } });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: 'Import CSV' }));
        const dialog = await screen.findByRole('dialog');
        const csv = 'manufacturer,model\nA,B';
        const file = Object.assign(new File([csv], 'modules.csv', { type: 'text/csv' }), { text: async () => csv });
        fireEvent.change(within(dialog).getByTestId('file-picker-input'), { target: { files: [file] } });
        await waitFor(() => expect(within(dialog).getByTestId('pm-equipment-import-ready')).toHaveTextContent('1 row ready to import.'));
    });

    it('offers no write to a person who may not manage', async () => {
        installFetch({ 'GET /pm/electrical-equipment': { body: LIST } });
        renderPage(false);
        await screen.findByText('Example Solar');
        for (const name of ['Equipment', 'Import CSV', /^Edit /, /^Delete /]) expect(screen.queryByRole('button', { name })).toBeNull();
        expect(screen.getByText('Only an admin can change the equipment library.')).toBeInTheDocument();
    });
});
