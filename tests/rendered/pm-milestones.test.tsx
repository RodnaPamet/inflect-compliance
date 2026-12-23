/**
 * The PM module's milestone pages (Islestone module A7b; Islestone's
 * `tests/rendered/milestones.test.tsx`, same licensor), rendered:
 *
 *   1. A project's milestones in its order, each with its due date, its
 *      progress and a "late" or "complete" mark, linking to its page.
 *   2. Only a reader the server offers `manageMilestones`, on a project that
 *      is not archived, may create, reorder, edit and delete them.
 *   3. Moving a milestone is one PATCH naming its neighbour; deleting one goes
 *      through the undo toast and Undo puts it back with nothing sent.
 *   4. The form creates a milestone as one POST with its name and date.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig } from 'swr';

interface CustomCall { id: number; factory: (id: number) => React.ReactElement }
const customCalls: CustomCall[] = [];
let nextSonnerId = 1;
jest.mock('sonner', () => ({
    Toaster: () => null,
    toast: Object.assign((msg: string) => msg, {
        custom: (factory: (id: number) => React.ReactElement) => {
            const id = nextSonnerId++;
            customCalls.push({ id, factory });
            return id;
        },
        dismiss: (id: string | number) => id,
        success: jest.fn(),
        error: jest.fn(),
        warning: jest.fn(),
        info: jest.fn(),
        message: jest.fn(),
        loading: jest.fn(),
    }),
}));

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
    usePathname: () => '/t/acme/pm/projects/WEB/milestones',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const mockReads: Record<string, unknown> = {};
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: async (url: string) => {
        if (!(url in mockReads)) throw new Error(`unexpected read ${url}`);
        return mockReads[url];
    },
}));

import { MilestonesView } from '@/components/pm/milestones/MilestonesView';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import type { MilestoneData } from '@/lib/pm/work-items/types';

const PROJECT = { id: 'p-web', name: 'Website', keyPrefix: 'WEB', archived: false };
const LIST = '/api/t/acme/pm/projects/p-web/milestones';
const BETA: MilestoneData = { id: 'm-beta', projectId: 'p-web', name: 'Beta', dueDate: '2026-12-01', progress: { scope: 4, done: 1 }, late: true };
const GA: MilestoneData = { id: 'm-ga', projectId: 'p-web', name: 'GA', dueDate: null, progress: { scope: 2, done: 2 }, late: false };
const MANAGE = { manageMilestones: true, planItems: true };

const fetchMock = jest.fn();
beforeEach(() => {
    __resetPendingUndoToastsForTest();
    customCalls.length = 0;
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    for (const k of Object.keys(mockReads)) delete mockReads[k];
});

const withSWR = (ui: React.ReactElement) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>);

describe("the PM project's milestones", () => {
    it('lists them in order with their due dates, progress and marks, each linking to its page', () => {
        mockReads[LIST] = [BETA, GA];
        withSWR(<MilestonesView project={PROJECT} initialMilestones={[BETA, GA]} affordances={MANAGE} />);
        const beta = screen.getByTestId('pm-milestone-m-beta');
        expect(within(beta).getByRole('link', { name: 'Beta' })).toHaveAttribute('href', '/t/acme/pm/projects/WEB/milestones/m-beta');
        expect(within(beta).getByText(/Due 01 Dec 2026/)).toBeInTheDocument();
        expect(within(beta).getByText('Late')).toBeInTheDocument();
        expect(within(beta).getByRole('progressbar', { name: 'Beta: 25% done' })).toBeInTheDocument();
        const ga = screen.getByTestId('pm-milestone-m-ga');
        expect(within(ga).getByText(/No due date/)).toBeInTheDocument();
        expect(within(ga).getByText('Complete')).toBeInTheDocument();
        // The first cannot move up, the last cannot move down.
        expect(within(beta).getByRole('button', { name: 'Move up: Beta' })).toBeDisabled();
        expect(within(ga).getByRole('button', { name: 'Move down: GA' })).toBeDisabled();
    });

    it('offers no change to a reader the server does not offer it, nor on an archived project', () => {
        mockReads[LIST] = [BETA];
        const { unmount } = withSWR(<MilestonesView project={PROJECT} initialMilestones={[BETA]} affordances={{ manageMilestones: false, planItems: false }} />);
        expect(screen.queryByRole('button', { name: 'Milestone' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Delete / })).toBeNull();
        unmount();
        withSWR(<MilestonesView project={{ ...PROJECT, archived: true }} initialMilestones={[BETA]} affordances={MANAGE} />);
        expect(screen.getByText(/its milestones are read-only/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
    });

    it('says there are none yet, and how to add one to a reader who may', () => {
        mockReads[LIST] = [];
        withSWR(<MilestonesView project={PROJECT} initialMilestones={[]} affordances={MANAGE} />);
        expect(screen.getByText(/No milestones yet/)).toHaveTextContent('Add one to group work towards a date.');
    });

    it('moves a milestone with one PATCH naming its neighbour', async () => {
        mockReads[LIST] = [BETA, GA];
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify(GA) });
        withSWR(<MilestonesView project={PROJECT} initialMilestones={[BETA, GA]} affordances={MANAGE} />);
        fireEvent.click(screen.getByRole('button', { name: 'Move up: GA' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/projects/p-web/milestones/m-ga');
        expect(init.method).toBe('PATCH');
        expect(JSON.parse(init.body as string)).toEqual({ position: { beforeId: 'm-beta' } });
    });

    it('deletes a milestone through the undo toast: it leaves at once, nothing is sent, and Undo puts it back', async () => {
        mockReads[LIST] = [BETA, GA];
        withSWR(<MilestonesView project={PROJECT} initialMilestones={[BETA, GA]} affordances={MANAGE} />);
        await screen.findByRole('link', { name: 'GA' });
        fireEvent.click(screen.getByRole('button', { name: 'Delete GA' }));
        await waitFor(() => expect(screen.queryByRole('link', { name: 'GA' })).toBeNull());
        expect(fetchMock).not.toHaveBeenCalled();
        const last = customCalls[customCalls.length - 1]!;
        const host = document.createElement('div');
        document.body.appendChild(host);
        const undoView = render(last.factory(last.id), { container: host });
        await act(async () => {
            fireEvent.click(undoView.getByRole('button', { name: /undo/i }));
        });
        await waitFor(() => expect(screen.getByRole('link', { name: 'GA' })).toBeInTheDocument());
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('creates a milestone as one POST with its name', async () => {
        mockReads[LIST] = [];
        fetchMock.mockResolvedValue({ ok: true, status: 201, text: async () => JSON.stringify({ ...BETA, progress: { scope: 0, done: 0 }, late: false }) });
        withSWR(<MilestonesView project={PROJECT} initialMilestones={[]} affordances={MANAGE} />);
        fireEvent.click(screen.getByRole('button', { name: 'Milestone' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: '  Beta  ' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create milestone' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe(LIST);
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body as string)).toEqual({ name: 'Beta', dueDate: null });
    });
});
