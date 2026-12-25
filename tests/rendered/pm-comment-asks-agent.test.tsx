/**
 * An agent asked by a comment on a work item (Islestone module 6.3d), rendered:
 * the comment, the edit box and the Activity show the agent by the name the server
 * gives with the comment, and a name it does not vouch for is plain text. Queries
 * are by role and label, in English and in Bulgarian, with jest-axe.
 */
import * as React from 'react';
import { act, fireEvent, render as renderUi, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => '/t/acme/pm/work-items/WEB-1', useSearchParams: () => new URLSearchParams() };
});

import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { ActivityPanel, CommentsPanel } from '@/components/pm/work-items/detail/collab-panels';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { ItemTextDocument } from '@/lib/pm/item-text';
import type { CommentRow } from '@/lib/pm/work-items/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

const ITEM = 'wi-1';
const COMMENTS = `/pm/work-items/${ITEM}/comments`;
const PEOPLE = [
    { id: 'u-ada', name: 'Ada Owner', email: 'ada@example.com', image: null },
    { id: 'u-bob', name: 'Bob Builder', email: 'bob@example.com', image: null },
];

const agentChip = (id = 'ag-1') => ({ type: 'agentMention', attrs: { id } });
const doc = (...content: unknown[]) => ({ type: 'doc', content: [{ type: 'paragraph', content }] }) as unknown as ItemTextDocument;
const words = (text: string) => ({ type: 'text', text });
const comment = (over: Partial<CommentRow> = {}): CommentRow =>
    ({
        id: 'co-1',
        authorUserId: 'u-ada',
        body: doc(agentChip(), words(' order the boards')),
        createdAt: new Date('2026-12-03T09:00:00.000Z'),
        editedAt: null,
        mentions: [],
        askedAgent: { id: 'ag-1', name: 'Helper', sessionId: 'se-1' },
        affordances: { edit: true, delete: true, markAnswer: false },
        ...over,
    }) as unknown as CommentRow;

type Answer = { status?: number; body: unknown };

/** The routes the panels call, each with its answer, and every call they made. */
function routes(more: Record<string, Answer | (() => Answer)>) {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const all: Record<string, Answer | (() => Answer)> = { 'GET /pm/members': { body: PEOPLE }, ...more };
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        const path = new URL(String(input).replace(/^.*\/api\/t\/acme/, 'http://x')).pathname;
        calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        const found = all[`${method} ${path}`] ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Not found' } } };
        const { status = 200, body } = typeof found === 'function' ? found() : found;
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: String(input), headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return { calls, of: (key: string) => calls.filter((c) => `${c.method} ${c.path}` === key) };
}

function render(ui: React.ReactElement) {
    const config = { states: [], types: [], labels: [], projects: [], teams: [], cycles: [], milestones: [] } as unknown as React.ComponentProps<typeof WorkConfigProvider>['config'];
    const affordances = { assign: true } as React.ComponentProps<typeof WorkConfigProvider>['affordances'];
    return renderUi(ui, {
        wrapper: ({ children }: { children: React.ReactNode }) => (
            <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
                <TenantProvider
                    value={{
                        userId: 'u-ada',
                        tenantId: 't-1',
                        tenantSlug: 'acme',
                        tenantName: 'Acme',
                        role: 'EDITOR',
                        membershipRole: 'EDITOR',
                        permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: true },
                        appPermissions: withModuleRoles(getPermissionsForRole('EDITOR'), { PM: 'MEMBER' } as never),
                        modules: { processCanvas: false, pm: true },
                    }}
                >
                    <KeyboardShortcutProvider>
                        <WorkConfigProvider config={config} affordances={affordances}>
                            {children}
                        </WorkConfigProvider>
                    </KeyboardShortcutProvider>
                    <Toaster />
                </TenantProvider>
            </SWRConfig>
        ),
    });
}

const panel = () => <CommentsPanel workItemId={ITEM} canComment answer={{ commentId: null, onMark: jest.fn() }} />;

beforeAll(() => {
    // jsdom has no layout: ProseMirror asks a Range where the caret is.
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
});

beforeEach(() => {
    mockLocale = 'en';
});

describe.each(['en', 'bg'] as const)('the comment that asked an agent, in %s', (locale) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it('names it as the server does, in the comments and in the Activity', async () => {
        const vouched = comment();
        const claimed = comment({ id: 'co-2', askedAgent: null, body: doc(agentChip('ag-9'), words(' too')) });
        routes({
            [`GET ${COMMENTS}`]: { body: { items: [vouched, claimed], nextCursor: null } },
            [`GET /pm/work-items/${ITEM}/activity`]: { body: { items: [{ kind: 'comment', id: 'co-1', actorUserId: 'u-ada', createdAt: vouched.createdAt, comment: { id: 'co-1', body: vouched.body, askedAgent: vouched.askedAgent } }] } },
        });
        const { container } = render(
            <>
                {panel()}
                <ActivityPanel workItemId={ITEM} />
            </>,
        );
        await waitFor(() => expect(screen.getAllByText('@Helper')).toHaveLength(2));
        for (const chip of screen.getAllByText('@Helper')) expect(chip).toHaveAttribute('data-agent-chip', 'asked');
        // Nobody vouches for the other, so it is no chip and shows no id.
        expect(screen.getByText(locale === 'en' ? 'Unknown agent' : 'Неизвестен агент', { exact: false })).toHaveAttribute('data-agent-chip', 'text');
        expect(container).not.toHaveTextContent('ag-9');
        expect(await axe(container)).toHaveNoViolations();
    });
});

it('keeps the agent by name in the box that edits the comment', async () => {
    const { of } = routes({ [`GET ${COMMENTS}`]: { body: { items: [comment()], nextCursor: null } }, [`PATCH ${COMMENTS}/co-1`]: { body: { id: 'co-1', edited: true } } });
    render(panel());
    await act(async () => {
        fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    });
    const box = await screen.findByRole('textbox', { name: 'Edit comment' });
    await waitFor(() => expect(within(box).getByText('@Helper')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(of(`PATCH ${COMMENTS}/co-1`)).toHaveLength(1));
    expect(of(`PATCH ${COMMENTS}/co-1`)[0]!.body).toEqual({ body: doc(agentChip(), words(' order the boards')) });
});
