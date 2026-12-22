/**
 * The PM module's settings, Files (Islestone module A31c; Islestone's
 * `tests/rendered/file-settings.test.tsx`, sub-phase 4.4a, same licensor; its
 * owner decision 453), in English and Bulgarian: the storage used against the
 * total, the two limits typed in megabytes (empty for the deployment's own) and
 * the switch, each change sent on the version read, with none offered to a
 * reader, and nothing read while the deployment keeps attachments closed.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/pm/files',
    useSearchParams: () => new URLSearchParams(),
}));

import { FileSettings, parseMegabytes } from '@/components/pm/settings/FileSettings';
import { getPermissionsForRole } from '@/lib/permissions';
import type { FileSettingsData, FileUsageData } from '@/lib/pm/files/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

const MB = 1_048_576;
const SETTINGS: FileSettingsData = {
    maxFileBytes: null,
    maxWorkspaceBytes: 2048 * MB,
    attachmentsOn: true,
    version: 3,
    ceilings: { maxFileBytes: 100 * MB, maxWorkspaceBytes: 10_240 * MB },
    effective: { maxFileBytes: 100 * MB, maxWorkspaceBytes: 2048 * MB },
};
const USAGE: FileUsageData = { byteCount: 512 * MB, reservedByteCount: 0, maxWorkspaceBytes: 2048 * MB, storageConfigured: true, scannerConfigured: true };

interface Call {
    method: string;
    path: string;
    body: unknown;
    ifMatch: string | null;
}
function installFetch({ settings = SETTINGS, usage = USAGE, put = { status: 200, body: SETTINGS as unknown } }: { settings?: FileSettingsData; usage?: FileUsageData; put?: { status: number; body: unknown } } = {}): Call[] {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace(/^.*\/api\/t\/acme/, '');
        const method = init?.method ?? 'GET';
        calls.push({ method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, ifMatch: new Headers(init?.headers).get('If-Match') });
        const { status, body } = method === 'PUT' ? put : { status: 200, body: path === '/pm/file-usage' ? usage : settings };
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: path, headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return calls;
}
const puts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT');

function renderPage(ui: React.ReactElement) {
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
                <main>{ui}</main>
                <Toaster />
            </TenantProvider>
        </SWRConfig>,
    );
}
const page = <FileSettings canManage open />;

beforeEach(() => {
    mockLocale = 'en';
});

describe('a limit typed in megabytes', () => {
    it("is the deployment's own when empty, whole megabytes, or refused", () => {
        expect(['', '  ', '25', ' 1 '].map(parseMegabytes)).toEqual([null, null, 25 * MB, MB]);
        expect(['0', '-1', '1.5', 'ten', '1e3', '9999999999'].map(parseMegabytes)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
    });
});

describe('settings, Files', () => {
    it('shows the storage used and the limits in force', async () => {
        installFetch({ usage: { ...USAGE, reservedByteCount: 5 * MB, scannerConfigured: false } });
        const { container } = renderPage(page);
        expect(screen.getByRole('heading', { level: 1, name: 'Files' })).toBeInTheDocument();
        expect(await screen.findByText('512.0 MB of 2.0 GB used.')).toBeInTheDocument();
        expect(screen.getByText('5.0 MB more is reserved by uploads on their way.')).toBeInTheDocument();
        expect(screen.getByText(/no malware scanner/)).toBeInTheDocument();
        expect(await screen.findByRole('textbox', { name: 'Largest file (MB)' })).toHaveValue('');
        expect(screen.getByRole('textbox', { name: 'Workspace total (MB)' })).toHaveValue('2048');
        expect(screen.getByText('This deployment allows at most 100.0 MB. In force now: 100.0 MB.')).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('saves both limits on the version read, and what is not whole megabytes is refused here', async () => {
        const calls = installFetch();
        renderPage(page);
        const largest = await screen.findByRole('textbox', { name: 'Largest file (MB)' });
        fireEvent.change(largest, { target: { value: '1.5' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save limits' }));
        expect(await screen.findByText('Enter a whole number of megabytes, at least 1, or leave the field empty.')).toBeInTheDocument();
        expect(puts(calls)).toEqual([]);
        fireEvent.change(largest, { target: { value: '25' } });
        fireEvent.change(screen.getByRole('textbox', { name: 'Workspace total (MB)' }), { target: { value: '' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save limits' }));
        await waitFor(() => expect(puts(calls)).toEqual([{ method: 'PUT', path: '/pm/file-settings', body: { maxFileBytes: 25 * MB, maxWorkspaceBytes: null, attachmentsOn: true }, ifMatch: '"3"' }]));
        expect(await screen.findByText('File settings saved.')).toBeInTheDocument();
    });

    it('keeps what was typed when the server refuses it, and says why', async () => {
        installFetch({ put: { status: 400, body: { error: { code: 'BAD_REQUEST', message: 'The per-file limit is above what this deployment allows.' } } } });
        renderPage(page);
        const largest = await screen.findByRole('textbox', { name: 'Largest file (MB)' });
        fireEvent.change(largest, { target: { value: '500' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save limits' }));
        expect(await screen.findByText('The per-file limit is above what this deployment allows.')).toBeInTheDocument();
        expect(largest).toHaveValue('500');
    });

    it('turns new attachments off, with no version while nothing was ever saved', async () => {
        const calls = installFetch({ settings: { ...SETTINGS, version: 0 } });
        renderPage(page);
        fireEvent.click(await screen.findByRole('switch', { name: 'Allow new attachments' }));
        await waitFor(() => expect(puts(calls)).toMatchObject([{ body: { attachmentsOn: false, maxWorkspaceBytes: 2048 * MB }, ifMatch: null }]));
    });

    it('offers a reader no change', async () => {
        installFetch();
        renderPage(<FileSettings canManage={false} open />);
        expect(screen.getByText(/changing them is for the people who manage them/)).toBeInTheDocument();
        expect(await screen.findByRole('switch', { name: 'Allow new attachments' })).toBeDisabled();
        expect(screen.getByRole('textbox', { name: 'Largest file (MB)' })).toBeDisabled();
        expect(screen.queryByRole('button', { name: 'Save limits' })).toBeNull();
    });

    it('reads nothing while the deployment keeps attachments closed', () => {
        const calls = installFetch();
        renderPage(<FileSettings canManage open={false} />);
        expect(screen.getByText(/Attachments are not switched on for this deployment/)).toBeInTheDocument();
        expect(calls).toEqual([]);
    });

    it('reads in Bulgarian', async () => {
        mockLocale = 'bg';
        installFetch();
        const { container } = renderPage(page);
        expect(await screen.findByText('Използвани са 512,0 MB от 2,0 GB.')).toBeInTheDocument();
        expect(await screen.findByRole('switch', { name: 'Разрешаване на нови прикачени файлове' })).toBeChecked();
        expect(await axe(container)).toHaveNoViolations();
    });
});
