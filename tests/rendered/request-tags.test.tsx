/**
 * Infleqt Audit 4Uh (#6451) — the firm's tags on evidence requests (owner
 * decisions 128-131), on the screens.
 *
 *   - the request page's tag field: a tag is created by typing or picked from
 *     the workspace's own, one POST each; removing goes through the undo
 *     window and only then DELETEs; a tag put on again inside that window
 *     stays; a viewer who may not tag sees the tags and nothing to change;
 *   - the new-request form's tags: typed or picked, one tag per key;
 *   - the request list: a filter by tag, from the tags the rows carry.
 */
import * as React from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests/r-1',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: (key: string | null) => swr(key) }));

const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
const undo = jest.fn();
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => toast,
    useToastWithUndo: () => undo,
}));

import {
    RequestFormTags,
    RequestTagsField,
    tagOptions,
} from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestTagsField';
import { filterRequests, rowTags } from '@/app/t/[tenantSlug]/(app)/audits/requests/RequestsClient';
import type { EvidenceRequestRow } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/request-types';
import type { RequestTagView, WorkspaceTag } from '@/lib/audit-evidence-requests/tags';
import en from '../../messages/en.json';

const m = en.requestTags;

const WORKSPACE: WorkspaceTag[] = [
    { key: 'stock', label: 'Stock', count: 4 },
    { key: 'year end', label: 'Year end', count: 2 },
];
const HELD: RequestTagView[] = [{ id: 'tag-1', label: 'Stock', key: 'stock' }];

const reload = jest.fn(async () => undefined);
const reloadWorkspace = jest.fn(async () => undefined);

beforeEach(() => {
    jest.clearAllMocks();
    swr.mockImplementation((key: string | null) => ({ data: key ? { tags: WORKSPACE } : undefined, mutate: reloadWorkspace }));
    global.fetch = jest.fn(async () => ({ ok: true, status: 201, json: async () => ({}) })) as unknown as typeof fetch;
});
afterEach(cleanup);

const posted = () =>
    (global.fetch as jest.Mock).mock.calls
        .filter(([, init]) => init?.method === 'POST')
        .map(([url, init]) => ({ url, body: JSON.parse(init.body as string) }));

describe('RequestTagsField', () => {
    it('creates a tag from what was typed, with one POST', async () => {
        const user = userEvent.setup();
        render(<RequestTagsField requestId="r-1" tags={HELD} editable onReload={reload} />);
        await user.click(screen.getByRole('combobox'));
        await user.type(screen.getByPlaceholderText(m.searchPlaceholder), '  Cut   off ');
        await user.click(await screen.findByRole('option', { name: m.create.replace('{tag}', 'Cut off') }));
        expect(posted()).toEqual([{ url: '/api/t/acme/audits/evidence-requests/r-1/tags', body: { label: 'Cut off' } }]);
        expect(reload).toHaveBeenCalled();
    });

    it('offers the workspace’s tags it does not carry, and picks one', async () => {
        const user = userEvent.setup();
        render(<RequestTagsField requestId="r-1" tags={HELD} editable onReload={reload} />);
        await user.click(screen.getByRole('combobox'));
        const listbox = await screen.findByRole('listbox');
        expect(within(listbox).queryByRole('option', { name: 'Stock' })).toBeNull();
        await user.click(within(listbox).getByRole('option', { name: 'Year end' }));
        expect(posted()).toEqual([{ url: '/api/t/acme/audits/evidence-requests/r-1/tags', body: { label: 'Year end' } }]);
    });

    it('removes through the undo window, and only then sends the DELETE', async () => {
        render(<RequestTagsField requestId="r-1" tags={HELD} editable onReload={reload} />);
        await act(async () => {
            screen.getByRole('button', { name: m.remove.replace('{tag}', 'Stock') }).click();
        });
        expect(global.fetch).not.toHaveBeenCalled();
        expect(screen.queryByText('Stock')).toBeNull();
        const [{ action, message }] = undo.mock.calls[0];
        expect(message).toBe(m.removed.replace('{tag}', 'Stock'));
        await act(async () => {
            await action();
        });
        expect(global.fetch).toHaveBeenCalledWith('/api/t/acme/audits/evidence-requests/r-1/tags/tag-1', { method: 'DELETE' });
    });

    describe('put on again during its undo window', () => {
        const removeButton = () => screen.queryByRole('button', { name: m.remove.replace('{tag}', 'Stock') });
        const takeOff = async () => {
            await act(async () => {
                removeButton()!.click();
            });
            expect(removeButton()).toBeNull();
        };
        const windowCloses = (n: number) =>
            act(async () => {
                await undo.mock.calls[n][0].action();
            });

        it.each(['picked', 'typed'])('%s, it stays: nothing is sent, and the delayed action does nothing', async (how) => {
            // Not yet among the workspace's tags when it is typed, so typing it offers to create it.
            swr.mockImplementation((key: string | null) => ({
                data: key ? { tags: how === 'picked' ? WORKSPACE : [] } : undefined,
                mutate: reloadWorkspace,
            }));
            undo.mockReturnValue('toast-1');
            const user = userEvent.setup();
            render(<RequestTagsField requestId="r-1" tags={HELD} editable onReload={reload} />);
            await takeOff();

            await user.click(screen.getByRole('combobox'));
            if (how === 'typed') await user.type(screen.getByPlaceholderText(m.searchPlaceholder), 'STOCK');
            const option = how === 'picked' ? 'Stock' : m.create.replace('{tag}', 'STOCK');
            await user.click(await screen.findByRole('option', { name: option }));
            expect(removeButton()).not.toBeNull();
            expect(toast.dismiss).toHaveBeenCalledWith('toast-1');

            await windowCloses(0);
            expect(global.fetch).not.toHaveBeenCalled();
            expect(removeButton()).not.toBeNull();
        });

        it('taken off once more, it waits its second window, not what is left of the first', async () => {
            const user = userEvent.setup();
            render(<RequestTagsField requestId="r-1" tags={HELD} editable onReload={reload} />);
            await takeOff();
            await user.click(screen.getByRole('combobox'));
            await user.click(await screen.findByRole('option', { name: 'Stock' }));
            await takeOff();

            await windowCloses(0);
            expect(global.fetch).not.toHaveBeenCalled();
            await windowCloses(1);
            expect(global.fetch).toHaveBeenCalledTimes(1);
            expect(global.fetch).toHaveBeenCalledWith('/api/t/acme/audits/evidence-requests/r-1/tags/tag-1', { method: 'DELETE' });
        });
    });

    it('stays hidden when the page is left and opened again inside the window, and can still be put back', async () => {
        const stock = () => screen.queryByRole('button', { name: m.remove.replace('{tag}', 'Stock') });
        undo.mockReturnValue('toast-1');
        const { unmount } = render(<RequestTagsField requestId="r-1" tags={HELD} editable onReload={reload} />);
        await act(async () => {
            stock()!.click();
        });
        unmount();

        const user = userEvent.setup();
        render(<RequestTagsField requestId="r-1" tags={HELD} editable onReload={reload} />);
        expect(stock()).toBeNull();
        await user.click(screen.getByRole('combobox'));
        await user.click(await screen.findByRole('option', { name: 'Stock' }));
        expect(stock()).not.toBeNull();
        expect(toast.dismiss).toHaveBeenCalledWith('toast-1');
        await act(async () => {
            await undo.mock.calls[0][0].action();
        });
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('shows a viewer who may not tag the tags and nothing to change', () => {
        render(<RequestTagsField requestId="r-1" tags={HELD} editable={false} onReload={reload} />);
        expect(screen.getByText('Stock')).toBeInTheDocument();
        expect(screen.queryByRole('combobox')).toBeNull();
        expect(screen.queryByRole('button', { name: m.remove.replace('{tag}', 'Stock') })).toBeNull();
        // Nor is the workspace's list read for them.
        expect(swr).toHaveBeenCalledWith(null);
    });

    it('says when a request carries no tags', () => {
        render(<RequestTagsField requestId="r-1" tags={[]} editable={false} onReload={reload} />);
        expect(screen.getByText(m.none)).toBeInTheDocument();
    });

    it('the picker leaves out what the request carries', () => {
        expect(tagOptions(WORKSPACE, HELD)).toEqual([{ value: 'year end', label: 'Year end' }]);
    });
});

describe('RequestFormTags', () => {
    it('keeps one tag per key, whatever was typed', async () => {
        const user = userEvent.setup();
        const onChange = jest.fn();
        render(<RequestFormTags labels={['Cash']} onChange={onChange} />);
        await user.click(screen.getByRole('combobox'));
        await user.type(screen.getByPlaceholderText(m.searchPlaceholder), 'Third party');
        await user.click(await screen.findByRole('option', { name: m.create.replace('{tag}', 'Third party') }));
        expect(onChange).toHaveBeenLastCalledWith(['Cash', 'Third party']);
    });
});

describe('the request list', () => {
    const row = (id: string, tags: RequestTagView[]): EvidenceRequestRow =>
        ({
            id,
            auditId: 'a-1',
            auditTitle: 'FY2026',
            number: 1,
            label: `ER-${id}`,
            title: `Request ${id}`,
            description: null,
            status: 'OPEN',
            overdue: false,
            requesters: [],
            requestees: [],
            tags,
        }) as unknown as EvidenceRequestRow;
    const rows = [
        row('1', [{ id: 'a', label: 'Stock', key: 'stock' }]),
        row('2', [{ id: 'b', label: 'Year end', key: 'year end' }, { id: 'c', label: 'Stock', key: 'stock' }]),
        row('3', []),
    ];

    it('offers each tag the rows carry once, by label', () => {
        expect(rowTags(rows)).toEqual([
            { key: 'stock', label: 'Stock' },
            { key: 'year end', label: 'Year end' },
        ]);
    });

    it('narrows to rows carrying any picked tag', () => {
        expect(filterRequests(rows, { tag: ['year end'] }, '', 'me').map((r) => r.id)).toEqual(['2']);
        expect(filterRequests(rows, { tag: ['stock', 'year end'] }, '', 'me').map((r) => r.id)).toEqual(['1', '2']);
        expect(filterRequests(rows, {}, '', 'me').map((r) => r.id)).toEqual(['1', '2', '3']);
    });
});
