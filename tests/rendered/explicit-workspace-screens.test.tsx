/**
 * The shared screens in a workspace that reaches no GRC page (Inflect Business
 * P02.1b): the new-task form and the breadcrumb trail, given the list the
 * server hands the shell, and the same screens given none, which is every
 * other workspace.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { SWRConfig } from 'swr';

jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/tasks',
    useSearchParams: () => new URLSearchParams(),
    useParams: () => ({ tenantSlug: 'acme' }),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (p: string) => `/api/t/acme${p}`,
    useTenantHref: () => (p: string) => `/t/acme${p}`,
    useTenantContext: () => ({ tenantSlug: 'acme', tenantName: 'Acme' }),
}));

jest.mock('@/components/observability/WebVitalsReporter', () => ({ WebVitalsReporter: () => null }));

import { NewTaskModal } from '@/app/t/[tenantSlug]/(app)/tasks/NewTaskModal';
import { ClientProviders } from '@/components/layout/ClientProviders';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { PageHeader } from '@/components/layout/PageHeader';
import { OfferedPagesProvider } from '@/lib/modules/use-offered-pages';
import { explicitOfferedPages } from '@/lib/modules/policy';

const asked: string[] = [];

beforeEach(() => {
    asked.length = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        asked.push(String(input));
        return { ok: true, status: 200, headers: new Headers(), json: async () => [], text: async () => '[]' } as unknown as Response;
    }) as unknown as typeof fetch;
});

function mount(pages: string[] | undefined, node: React.ReactNode) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <OfferedPagesProvider pages={pages}>{node}</OfferedPagesProvider>
        </SWRConfig>,
    );
}

const TRAIL = [
    { label: 'Dashboard', href: '/t/acme/dashboard' },
    { label: 'Tasks', href: '/t/acme/tasks' },
    { label: 'Call the supplier' },
];

/** Both places a page mounts its trail, inside the shell's providers. */
function Trails() {
    return (
        <ClientProviders userId="u1">
            <PageBreadcrumbs items={TRAIL} />
            <PageHeader title="Call the supplier" breadcrumbs={TRAIL} />
        </ClientProviders>
    );
}

describe('an EXPLICIT module workspace', () => {
    it('offers no control and no record to link on a new task, and asks no GRC route', async () => {
        mount(explicitOfferedPages(), <NewTaskModal open setOpen={jest.fn()} onCreated={jest.fn()} />);
        expect(await screen.findByRole('textbox', { name: /title/i })).toBeInTheDocument();
        expect(document.getElementById('task-control-input')).toBeNull();
        expect(document.getElementById('link-entity-type')).toBeNull();
        expect(document.getElementById('add-link-btn')).toBeNull();
        expect(asked.filter((u) => !u.startsWith('/api/t/acme/users/'))).toEqual([]);
    });

    it('leaves the GRC dashboard out of the trail', () => {
        mount(explicitOfferedPages(), <Trails />);
        expect(screen.queryByText('Dashboard')).toBeNull();
        expect(screen.getAllByRole('link', { name: 'Tasks' })).toHaveLength(2);
    });
});

describe('every other workspace', () => {
    it('keeps the control picker and the links', async () => {
        mount(undefined, <NewTaskModal open setOpen={jest.fn()} onCreated={jest.fn()} />);
        expect(await screen.findByRole('textbox', { name: /title/i })).toBeInTheDocument();
        expect(document.getElementById('task-control-input')).not.toBeNull();
        expect(document.getElementById('link-entity-type')).not.toBeNull();
    });

    it('keeps the dashboard in the trail', () => {
        mount(undefined, <Trails />);
        const links = screen.getAllByRole('link', { name: 'Dashboard' });
        expect(links.map((l) => l.getAttribute('href'))).toEqual(['/t/acme/dashboard', '/t/acme/dashboard']);
    });
});
