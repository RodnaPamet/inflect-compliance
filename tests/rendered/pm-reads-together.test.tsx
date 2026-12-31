/**
 * The module's screens read together (`src/components/pm/live/ReadsTogether.tsx`): what
 * several components of one screen ask through `useTenantSWR` goes out as one request, and
 * neither they nor a component outside the module can tell.
 */
import { render, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';

jest.mock('@/lib/tenant-context-provider', () => ({ useTenantApiUrl: () => (path: string) => `/api/t/acme${path}` }));

import { ReadsTogether } from '@/components/pm/live/ReadsTogether';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';

const fetched = jest.fn();
const answered = (body: unknown, status = 200) => ({ ok: status < 400, status, url: '', json: async () => body });

function Read({ path }: { path: string }) {
    const { data, error } = useTenantSWR<{ said: string }>(path, { errorRetryCount: 0 });
    return <p>{error ? `${path}: ${error.name}, ${error.message}` : `${path}: ${data?.said ?? 'waiting'}`}</p>;
}
const screenOf = (together: boolean, paths: string[]) => {
    const reads = paths.map((path) => <Read key={path} path={path} />);
    return render(<SWRConfig value={{ provider: () => new Map() }}>{together ? <ReadsTogether>{reads}</ReadsTogether> : reads}</SWRConfig>);
};
const addresses = () => fetched.mock.calls.map(([url]) => url as string);

beforeEach(() => {
    fetched.mockReset();
    global.fetch = fetched as unknown as typeof fetch;
});

it('what the parts of a screen ask goes out as one request', async () => {
    fetched.mockResolvedValue(answered({ answers: [{ status: 200, body: { said: 'the item' } }, { status: 404, body: { error: { code: 'NOT_FOUND', message: 'No such page.' } } }, { status: 200, body: { said: 'nobody' } }] }));
    screenOf(true, ['/pm/work-items/i1', '/pm/pages/p1', '/pm/work-items/i1/watchers']);
    await waitFor(() => expect(screen.getByText('/pm/work-items/i1: the item')).toBeInTheDocument());
    expect(screen.getByText('/pm/pages/p1: ApiClientError, No such page.')).toBeInTheDocument();
    expect(screen.getByText('/pm/work-items/i1/watchers: nobody')).toBeInTheDocument();
    expect(addresses()).toEqual(['/api/t/acme/pm/together?read=work-items%2Fi1&read=pages%2Fp1&read=work-items%2Fi1%2Fwatchers']);
});

it('outside the module each asks by itself', async () => {
    fetched.mockImplementation(async (url: string) => answered({ said: url }));
    screenOf(false, ['/pm/work-items/i1', '/pm/pages/p1']);
    await waitFor(() => expect(screen.getByText('/pm/pages/p1: /api/t/acme/pm/pages/p1')).toBeInTheDocument());
    expect(addresses()).toEqual(['/api/t/acme/pm/work-items/i1', '/api/t/acme/pm/pages/p1']);
});
