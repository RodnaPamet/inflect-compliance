/**
 * The workspace owner's module records on the Modules page (Inflect Business
 * P12.3c): an open export offers a file per kind and saves only a complete
 * one; a closed window says so; a module not held is not shown.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const reads: Record<string, { data: unknown; error: unknown; isLoading: boolean; mutate: jest.Mock }> = {};
const read = (path: string) => {
    reads[path] ??= { data: undefined, error: undefined, isLoading: false, mutate: jest.fn() };
    return reads[path];
};
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: (path: string) => read(path) }));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantHref: () => (p: string) => `/t/acme${p}`,
    useTenantContext: () => ({ tenantSlug: 'acme' }),
}));

import { ModuleRecordsSection } from '@/app/t/[tenantSlug]/(app)/admin/modules/ModuleRecordsSection';
import en from '../../messages/en.json';

const records = en.admin.modules.records;
const NOT_GRANTED = (module: string) => ({ module, open: false, reason: 'MODULE_EXPORT_NOT_GRANTED' });

function setStatuses(crm: unknown, erp: unknown = NOT_GRANTED('ERP'), pm: unknown = { module: 'PM', open: false, reason: 'MODULE_EXPORT_NOT_OFFERED' }) {
    read('/admin/module-exports/CRM').data = crm;
    read('/admin/module-exports/ERP').data = erp;
    read('/admin/module-exports/PM').data = pm;
}

const createObjectURL = jest.fn(() => 'blob:export');
const revokeObjectURL = jest.fn();

beforeEach(() => {
    for (const k of Object.keys(reads)) delete reads[k];
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
});
afterEach(() => {
    delete (globalThis as { fetch?: unknown }).fetch;
});

it('renders nothing where no module can be exported', () => {
    setStatuses(NOT_GRANTED('CRM'));
    const { container } = render(<ModuleRecordsSection />);
    expect(container).toBeEmptyDOMElement();
});

it('an open export offers a file per kind, with the plan’s phase', () => {
    setStatuses({ module: 'CRM', open: true, phase: 'SUSPENDED', contract: 'inflect-crm-export/1', kinds: ['accounts', 'leads'] });
    render(<ModuleRecordsSection />);
    expect(screen.getByText(records.title)).toBeInTheDocument();
    expect(screen.getByText(records.phase.SUSPENDED)).toBeInTheDocument();
    expect(screen.getByTestId('module-export-CRM-accounts')).toHaveTextContent(records.kind.accounts);
    expect(screen.getByTestId('module-export-CRM-leads')).toHaveTextContent(records.kind.leads);
    expect(screen.queryByTestId('module-export-ERP')).toBeNull();
    expect(screen.queryByTestId('module-export-PM')).toBeNull();
});

it('a closed exit window says so, with nothing to download', () => {
    setStatuses({ module: 'CRM', open: false, reason: 'MODULE_EXPORT_WINDOW_CLOSED' });
    render(<ModuleRecordsSection />);
    expect(screen.getByTestId('module-export-closed-CRM')).toHaveTextContent(records.windowClosed);
    expect(screen.queryByRole('button')).toBeNull();
});

it('an open module with no exporter says it has nothing yet', () => {
    setStatuses(NOT_GRANTED('CRM'), { module: 'ERP', open: true, phase: 'ACTIVE', contract: null, kinds: [] });
    render(<ModuleRecordsSection />);
    expect(screen.getByTestId('module-export-nothing-ERP')).toHaveTextContent(records.nothingYet);
});

it('a download reads every page, then saves one file', async () => {
    setStatuses({ module: 'CRM', open: true, phase: 'ENDED_EXIT_WINDOW', contract: 'inflect-crm-export/1', kinds: ['accounts'] });
    const urls: string[] = [];
    (globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: string) => {
        urls.push(url);
        const last = urls.length === 2;
        return {
            ok: true,
            status: 200,
            json: async () => ({
                contract: 'inflect-crm-export/1',
                module: 'CRM',
                kind: 'accounts',
                phase: 'ENDED_EXIT_WINDOW',
                exportedAt: '2026-12-19T10:00:00.000Z',
                rows: last ? [{ id: 'a3' }] : [{ id: 'a1' }, { id: 'a2' }],
                nextCursor: last ? null : 'cur 1',
            }),
        };
    });
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<ModuleRecordsSection />);
    fireEvent.click(screen.getByTestId('module-export-CRM-accounts'));
    await waitFor(() => expect(screen.getByTestId('module-export-done-CRM')).toBeInTheDocument());
    expect(urls).toEqual([
        '/api/t/acme/admin/module-exports/CRM?kind=accounts',
        '/api/t/acme/admin/module-exports/CRM?kind=accounts&cursor=cur%201',
    ]);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
    const text = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsText(blob);
    });
    const file = JSON.parse(text);
    expect(file).toMatchObject({ module: 'CRM', kind: 'accounts', rowCount: 3 });
    expect(file.rows.map((r: { id: string }) => r.id)).toEqual(['a1', 'a2', 'a3']);
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
});

it('a refusal part way saves nothing and shows the server’s reason', async () => {
    setStatuses({ module: 'CRM', open: true, phase: 'ENDED_EXIT_WINDOW', contract: 'inflect-crm-export/1', kinds: ['accounts'] });
    (globalThis as { fetch?: unknown }).fetch = jest.fn(async () => ({
        ok: false,
        status: 409,
        json: async () => ({ error: { message: 'This module’s records cannot be exported now.' } }),
    }));
    render(<ModuleRecordsSection />);
    fireEvent.click(screen.getByTestId('module-export-CRM-accounts'));
    expect(await screen.findByTestId('module-export-failed-CRM')).toHaveTextContent(
        'This module’s records cannot be exported now.',
    );
    expect(createObjectURL).not.toHaveBeenCalled();
});

it('a failed status read offers a retry of the failed read', () => {
    setStatuses(NOT_GRANTED('CRM'));
    read('/admin/module-exports/ERP').data = undefined;
    read('/admin/module-exports/ERP').error = new Error('boom');
    render(<ModuleRecordsSection />);
    fireEvent.click(screen.getByTestId('module-records-retry'));
    expect(read('/admin/module-exports/ERP').mutate).toHaveBeenCalledTimes(1);
    expect(read('/admin/module-exports/CRM').mutate).not.toHaveBeenCalled();
});
