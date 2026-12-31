/**
 * What a work item's agents proposed, on the item's page (Islestone module
 * 6.3e), rendered: what waits for a decision stands open before what the agent
 * wrote, whichever session it is from, with what it would change and, under
 * that, the item's assignee's decision; what the server withheld or the guard
 * marked is decided in the review queue; every entry says how its proposal
 * stands, one nobody approved among them; and a comment or a change an agent
 * made by itself names the agent beside the person. English and Bulgarian, with
 * axe.
 */
import * as React from 'react';
import { fireEvent, render as renderUi, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => '/t/acme/pm/work-items/WEB-1', useSearchParams: () => new URLSearchParams() };
});

import { GuestView } from '@/components/guest/guest-view';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { PinnedAnswer } from '@/components/pm/work-items/detail/AnswerControls';
import { ActivityPanel, CommentsPanel } from '@/components/pm/work-items/detail/collab-panels';
import { DelegatePanel } from '@/components/pm/work-items/detail/DelegatePanel';
import { AskedLine } from '@/components/pm/work-items/detail/comment-asks-agent';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import type { ModuleProposalReview } from '@/lib/modules/agent-proposal-view';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { DelegateProposalDto, DelegateSessionDto, WorkItemDelegateDto } from '@/lib/pm/delegate/types';
import type { WorkItemDetailData } from '@/lib/pm/work-items/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

const ITEM = 'wi-1';
const BASE = `/pm/work-items/${ITEM}`;
const PEOPLE = [
    { id: 'u-ada', name: 'Ada Owner', email: 'ada@example.com', image: null },
    { id: 'u-bob', name: 'Bob Builder', email: 'bob@example.com', image: null },
];

const at = new Date('2026-12-03T09:00:00.000Z');
const session = (over: Partial<DelegateSessionDto> = {}): DelegateSessionDto => ({
    id: 'se-1',
    agent: { id: 'ag-1', name: 'Helper' },
    status: 'ACTIVE',
    startedByUserId: 'u-bob',
    startedByRule: null,
    createdAt: at,
    pickedUpAt: at,
    lastSignAt: at,
    endedAt: null,
    endReason: null,
    endedByUserId: null,
    entries: [],
    earlierEntries: 0,
    runsHere: false,
    run: null,
    tokensUsed: null,
    startRefusal: null,
    ...over,
});
const ended = (over: Partial<DelegateSessionDto> = {}) => session({ status: 'COMPLETE', endReason: 'FINISHED', endedAt: at, ...over });
const naming = (proposalId: string, seq = 2): DelegateSessionDto['entries'][number] => ({ id: `en-${proposalId}`, seq, kind: 'ACTION', text: 'I proposed a change.', authorUserId: null, proposalId, commentId: null, commentDeleted: false, createdAt: at });

const review = (over: Partial<ModuleProposalReview> = {}): ModuleProposalReview => ({
    diff: { status: 'UPDATE', fields: [{ field: 'title', before: 'Order boards', after: 'Order six boards', changed: true, baseHasField: true }], baseDigest: null, comparedFieldCount: 1 },
    withheld: null,
    flagged: false,
    approvalsRecorded: 0,
    approvalsRequired: 1,
    signedByReader: false,
    mayApprove: true,
    mayReject: true,
    expiresAt: new Date('2026-12-10T09:00:00.000Z'),
    ...over,
});
const proposal = (over: Partial<DelegateProposalDto> = {}): DelegateProposalDto => ({
    id: 'pr-1',
    sessionId: 'se-1',
    sourceModule: 'PM',
    moduleAction: 'work_item_change',
    state: 'WAITING',
    decidedByUserId: null,
    decidedAt: null,
    madeForUserId: null,
    review: over.state && over.state !== 'WAITING' ? null : review(),
    ...over,
});
const answerOf = (sessions: DelegateSessionDto[], proposals: DelegateProposalDto[], decide = true): WorkItemDelegateDto => ({
    delegate: { id: 'ag-1', name: 'Helper', ready: true },
    sessions,
    proposals,
    affordances: { delegate: false, steer: false, decide },
});
const item = (over: Partial<WorkItemDetailData> = {}) =>
    ({ id: ITEM, key: 'WEB-1', title: 'Order boards', version: 7, assigneeId: 'u-ada', stateCategory: 'STARTED', delegate: { agentId: 'ag-1', name: 'Helper', status: 'ACTIVE' }, labelIds: [], ...over }) as unknown as WorkItemDetailData;

type Answer = { status?: number; body: unknown };
function routes(more: Record<string, Answer>) {
    const writes: string[] = [];
    const all: Record<string, Answer> = { 'GET /pm/members': { body: PEOPLE }, 'GET /pm/delegates': { body: { items: [] } }, ...more };
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        const { pathname, search } = new URL(String(input).replace(/^.*\/api\/t\/acme/, 'http://x'));
        // A later page of a list has an answer of its own.
        const path = pathname + search;
        if (method !== 'GET') writes.push(`${method} ${path}`);
        const { status = 200, body } = all[`${method} ${path}`] ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Not found' } } };
        const text = JSON.stringify(body);
        return { ok: status < 400, status, url: String(input), headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return writes;
}
const page = (answer: WorkItemDelegateDto, more: Record<string, Answer> = {}) => routes({ [`GET ${BASE}/delegate`]: { body: answer }, ...more });

function render(ui: React.ReactElement, role: 'EDITOR' | 'ADMIN' = 'EDITOR') {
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
                        role,
                        membershipRole: role,
                        permissions: { canRead: true, canWrite: true, canAdmin: role === 'ADMIN', canAudit: false, canExport: true },
                        appPermissions: withModuleRoles(getPermissionsForRole(role), { PM: 'MEMBER' } as never),
                        modules: { processCanvas: false, pm: true },
                    }}
                >
                    <KeyboardShortcutProvider>
                        <WorkConfigProvider config={config} affordances={affordances}>
                            {children}
                        </WorkConfigProvider>
                    </KeyboardShortcutProvider>
                </TenantProvider>
            </SWRConfig>
        ),
    });
}

const waiting = () => screen.findByRole('group', { name: 'Work item change' });

beforeEach(() => {
    mockLocale = 'en';
});

describe('what waits for a decision', () => {
    it("shows the item's assignee what it would change and, under that, Approve, which the server answers with how it stands now", async () => {
        const approved = answerOf([session({ entries: [naming('pr-1')] })], [proposal({ state: 'APPROVED', decidedByUserId: 'u-ada', decidedAt: at })]);
        const writes = page(answerOf([session({ entries: [naming('pr-1')] })], [proposal()]), { [`POST ${BASE}/delegate/proposals/pr-1/approve`]: { body: approved } });
        const { container } = render(<DelegatePanel item={item()} />);
        const shown = await waiting();
        expect(screen.getByRole('heading', { name: 'Proposals that wait for a decision' })).toBeInTheDocument();
        expect(within(shown).getByText('Proposed by Helper')).toBeInTheDocument();
        expect(within(shown).getByText(/^Decide by /)).toBeInTheDocument();
        expect(within(shown).queryByText(/approvals so far/)).toBeNull();
        const diff = within(shown).getByTestId('proposal-diff-pr-1');
        expect(diff).toHaveTextContent('Order boards');
        expect(diff).toHaveTextContent('Order six boards');
        // Approve is a child of what it approves; Reject, which only withdraws, stands apart.
        const approve = within(diff).getByRole('button', { name: 'Approve: Work item change' });
        expect(within(diff).queryByRole('button', { name: /Reject/ })).toBeNull();
        expect(screen.getByText('Its proposal waits for a decision')).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();

        fireEvent.click(approve);
        await waitFor(() => expect(writes).toEqual([`POST ${BASE}/delegate/proposals/pr-1/approve`]));
        expect(await screen.findByText(/^Its proposal was approved by Ada Owner on /)).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('group', { name: 'Work item change' })).toBeNull());
    });

    it('rejects, and stands open outside the fold of the earlier session it is from', async () => {
        const writes = page(answerOf([session({ id: 'se-2' }), ended({ entries: [naming('pr-1')] })], [proposal()]), {
            [`POST ${BASE}/delegate/proposals/pr-1/reject`]: { body: answerOf([ended({ entries: [naming('pr-1')] })], [proposal({ state: 'REJECTED', decidedByUserId: 'u-ada', decidedAt: at })]) },
        });
        render(<DelegatePanel item={item()} />);
        const shown = await waiting();
        expect(shown.closest('details')).toBeNull();
        fireEvent.click(within(shown).getByRole('button', { name: 'Reject: Work item change' }));
        expect(await screen.findByText(/^Its proposal was rejected by Ada Owner on /)).toBeInTheDocument();
        expect(writes).toEqual([`POST ${BASE}/delegate/proposals/pr-1/reject`]);
    });

    it('is read, and not decided, by everybody else', async () => {
        page(answerOf([session()], [proposal()], false));
        render(<DelegatePanel item={item({ assigneeId: 'u-bob' })} />);
        const shown = await waiting();
        expect(shown).toHaveTextContent('Order six boards');
        expect(within(shown).getByText('The person this work item is assigned to decides this.')).toBeInTheDocument();
        expect(within(shown).queryByRole('button')).toBeNull();
    });

    it.each([
        ['their own approval is in', review({ signedByReader: true, approvalsRecorded: 1, approvalsRequired: 2 }), /A second approval has to come from a different person/, true],
        ['the change asks a permission they do not hold', review({ mayApprove: false }), /Your permissions do not cover approving this kind of proposal/, true],
        ['they only read this workspace', review({ mayApprove: false, mayReject: false }), /You have read access to this workspace but not write access/, false],
    ])('offers no Approve where %s, and says why', async (_why, over, says, rejects) => {
        page(answerOf([session()], [proposal({ review: over })]));
        render(<DelegatePanel item={item()} />);
        const shown = await waiting();
        expect(within(shown).getByText(says)).toBeInTheDocument();
        expect(within(shown).queryByRole('button', { name: /Approve/ })).toBeNull();
        expect(within(shown).queryAllByRole('button', { name: /Reject/ })).toHaveLength(rejects ? 1 : 0);
        expect(within(shown).queryAllByText('1 of 2 approvals so far')).toHaveLength(over.approvalsRequired === 2 ? 1 : 0);
    });

    it.each([
        ['PERSONAL_DATA', review({ diff: null, withheld: 'PERSONAL_DATA' }), /The agent read personal data on the way to this proposal/],
        ['SECRET', review({ diff: null, withheld: 'SECRET' }), /seems to contain a password, a key/],
        ['NOT_SEEN', review({ diff: null, withheld: 'NOT_SEEN' }), /about a record you cannot see/],
        ['the guard marked it', review({ flagged: true }), /AI safety check marked this proposal/],
    ])('sends to the review queue what is not decided here: %s', async (_why, over, says) => {
        page(answerOf([session()], [proposal({ review: over })]));
        const first = render(<DelegatePanel item={item()} />);
        const shown = await waiting();
        expect(within(shown).getByRole('status')).toHaveTextContent(says);
        expect(within(shown).queryByRole('button')).toBeNull();
        expect(within(shown).queryByRole('link')).toBeNull();
        first.unmount();
        // Whoever may open the queue is led there.
        render(<DelegatePanel item={item()} />, 'ADMIN');
        expect(within(await waiting()).getByRole('link', { name: 'Open it in the review queue' })).toHaveAttribute('href', '/t/acme/agents/proposals?proposal=pr-1');
    });

    it.each([
        ["in the queue's words where it has them", { reason: 'MODULE_PROPOSAL_APPROVER_NEEDS_KEY' }, 'Approving this proposal makes the change as you, so it needs the permission that change asks for. Somebody who has it can approve this one.'],
        ["in the server's where it has none", { reason: 'STALE' }, 'The work item has changed since.'],
    ])('says why a decision was refused, %s, and keeps the proposal', async (_how, details, says) => {
        page(answerOf([session()], [proposal()]), { [`POST ${BASE}/delegate/proposals/pr-1/approve`]: { status: 409, body: { error: { code: 'CONFLICT', message: 'The work item has changed since.', details } } } });
        render(<DelegatePanel item={item()} />);
        fireEvent.click(within(await waiting()).getByRole('button', { name: /Approve/ }));
        expect(await screen.findByRole('alert')).toHaveTextContent(says);
        expect(within(await waiting()).getByRole('button', { name: /Approve/ })).toBeEnabled();
    });

    it('says how many more wait than it shows', async () => {
        page(answerOf([session()], [proposal(), proposal({ id: 'pr-2', review: null }), proposal({ id: 'pr-3', review: null })]));
        render(<DelegatePanel item={item()} />);
        await waiting();
        expect(screen.getByText('2 more proposals wait and are shown here as these are decided.')).toBeInTheDocument();
    });
});

describe('how an entry says its proposal stands', () => {
    const states = [
        proposal({ id: 'p-exp', state: 'EXPIRED' }),
        proposal({ id: 'p-held', state: 'HELD_BACK' }),
        proposal({ id: 'p-auto', state: 'AUTOMATIC', madeForUserId: 'u-bob' }),
    ];
    const all = answerOf([session({ entries: states.map((p, i) => naming(p.id, i + 2)) })], states);

    it.each([
        ['en', ['Nobody decided its proposal in time', "Its proposal was held back by the workspace's AI safety check", 'Made at once, as Bob Builder, and reviewed by nobody']],
        ['bg', ['Никой не взе решение по предложението навреме', 'Предложението е задържано от проверката за безопасност на ИИ в работното пространство', 'Направено веднага, от името на Bob Builder, без преглед от човек']],
    ] as const)('in %s, and nothing is left to decide', async (locale, says) => {
        mockLocale = locale;
        page(all);
        const { container } = render(<DelegatePanel item={item()} />);
        const entries = within(await screen.findByRole('list')).getAllByRole('listitem');
        says.forEach((text, i) => expect(entries[i]).toHaveTextContent(text));
        expect(screen.queryByRole('group')).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('as it did before, where the answer carries no proposals: a container of the release before', async () => {
        const { proposals: _none, ...before } = answerOf([session({ entries: [naming('pr-1')] })], []);
        void _none;
        page(before as WorkItemDelegateDto);
        render(<DelegatePanel item={item()} />);
        expect(await screen.findByText('With a proposal that waits for approval or was decided')).toBeInTheDocument();
    });
});

it('decides in Bulgarian', async () => {
    mockLocale = 'bg';
    page(answerOf([session({ entries: [naming('pr-1')] })], [proposal(), proposal({ id: 'pr-2', review: review({ diff: null, withheld: 'SECRET' }) })]));
    const { container } = render(<DelegatePanel item={item()} />, 'ADMIN');
    const [first, second] = await screen.findAllByRole('group', { name: 'Промяна на работен елемент' });
    expect(screen.getByRole('heading', { name: 'Предложения, които чакат решение' })).toBeInTheDocument();
    expect(within(first!).getByRole('button', { name: 'Одобряване: Промяна на работен елемент' })).toBeInTheDocument();
    expect(within(first!).getByText('Предложено от Helper')).toBeInTheDocument();
    expect(second!).toHaveTextContent('Изглежда, че предложението съдържа парола, ключ или други поверителни данни');
    expect(within(second!).getByRole('link', { name: 'Отваряне в опашката за преглед' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
});

describe('what an agent wrote or changed by itself', () => {
    const text = (said: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: said }] }] });
    const byAgent = { id: 'ag-1', name: 'Helper' };
    const comment = (id: string, over: object = {}) => ({ id, workItemId: ITEM, authorUserId: 'u-bob', body: text(`Text of ${id}`), editedAt: null, createdAt: at, ...over });

    it.each([
        ['en', 'Helper for Bob Builder (without an approval)', 'Removed agent for Bob Builder (without an approval)'],
        ['bg', 'Helper от името на Bob Builder (без одобрение)', null],
    ] as const)('names the agent and the person, on a comment, on the answer and in Activity, in %s', async (locale, both, gone) => {
        mockLocale = locale;
        routes({
            [`GET ${BASE}/delegate`]: { body: answerOf([], []) },
            [`GET ${BASE}/comments`]: { body: { items: [comment('c-1', { byAgent }), comment('c-2'), comment('c-3', { byAgent: { id: 'ag-0', name: null } })], pageInfo: { hasNextPage: false } } },
            [`GET ${BASE}/activity`]: {
                body: {
                    items: [
                        { kind: 'change', id: 'a-1', createdAt: at, actorUserId: 'u-bob', action: 'WORK_ITEM_UPDATED', detailsJson: {}, byAgent },
                        { kind: 'change', id: 'a-2', createdAt: at, actorUserId: 'u-bob', action: 'WORK_ITEM_UPDATED', detailsJson: {} },
                    ],
                    pageInfo: { hasNextPage: false },
                },
            },
        });
        const answered = item({ answer: { ...comment('c-1', { byAgent }), createdAt: at.toISOString() } as unknown as WorkItemDetailData['answer'] });
        const { container } = render(
            <>
                <PinnedAnswer item={answered} row={answered} canEdit={false} />
                <CommentsPanel item={item()} canComment={false} answer={{ commentId: null, onMark: () => undefined }} />
                <ActivityPanel workItemId={ITEM} />
            </>,
        );
        const [comments, activity] = await waitFor(() => {
            const lists = screen.getAllByRole('list');
            expect(within(lists[0]!).getAllByRole('listitem')).toHaveLength(3);
            expect(within(lists[1]!).getAllByRole('listitem')).toHaveLength(2);
            return lists;
        });
        await waitFor(() => expect(within(comments!).getAllByRole('listitem')[0]).toHaveTextContent(both));
        expect(within(comments!).getAllByRole('listitem')[1]).not.toHaveTextContent('Helper');
        if (gone) expect(within(comments!).getAllByRole('listitem')[2]).toHaveTextContent(gone);
        expect(within(activity!).getAllByRole('listitem')[0]).toHaveTextContent(both);
        expect(within(activity!).getAllByRole('listitem')[1]).not.toHaveTextContent('Helper');
        // The answer, the comment and the change.
        expect(screen.getAllByText(both, { exact: false }).length).toBeGreaterThanOrEqual(3);
        expect(await axe(container)).toHaveNoViolations();
    });

    const change = (id: string, over: object = {}) => ({ kind: 'change', id, createdAt: at, actorUserId: 'u-bob', action: 'WORK_ITEM_UPDATED', detailsJson: {}, ...over });
    const activityOf = (container: HTMLElement) => within(container).getAllByRole('listitem');

    it.each([
        ['en', 'Show older entries', 'Drafted by Helper, approved by the author'],
        ['bg', 'Показване на по-стари записи', 'Чернова от Helper, одобрена от автора'],
    ] as const)('shows the older entries of the Activity a page at a time, and a drafted answer as one, in %s', async (locale, older, draftedBy) => {
        mockLocale = locale;
        const drafted = { agent: 'Helper', records: [], unseen: 1 };
        const said = { kind: 'comment', id: 'c-9', createdAt: at, actorUserId: 'u-bob', comment: { id: 'c-9', body: text('Six boards.'), editedAt: null, askedAgent: null, drafted } };
        routes({
            [`GET ${BASE}/activity`]: { body: { items: [change('a-3'), said], pageInfo: { hasNextPage: true, nextCursor: 'two' } } },
            [`GET ${BASE}/activity?cursor=two`]: { body: { items: [change('a-2', { byAgent })], pageInfo: { hasNextPage: true, nextCursor: 'one' } } },
            [`GET ${BASE}/activity?cursor=one`]: { body: { items: [change('a-1')], pageInfo: { hasNextPage: false } } },
        });
        const { container } = render(<ActivityPanel workItemId={ITEM} />);
        const more = await screen.findByRole('button', { name: older });
        expect(screen.getByTestId('pm-drafted-answer')).toHaveTextContent(draftedBy);
        // Nothing older is read before somebody asks.
        expect((global.fetch as jest.Mock).mock.calls.map(([url]) => String(url)).filter((url) => url.includes('cursor'))).toEqual([]);
        const entries = () => within(screen.getAllByRole('list')[0]!).getAllByText(/Bob Builder/).length;
        fireEvent.click(more);
        await waitFor(() => expect(entries()).toBe(3));
        expect(activityOf(container).at(-1)).toHaveTextContent('Helper');
        fireEvent.click(screen.getByRole('button', { name: older }));
        await waitFor(() => expect(entries()).toBe(4));
        expect(screen.queryByRole('button', { name: older })).not.toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it.each([
        ['en', 'An agent for Bob Builder (without an approval)', 'Asked an agent'],
        ['bg', 'Агент от името на Bob Builder (без одобрение)', 'Възложено на агент'],
    ] as const)('is an agent’s to a guest, and not one that was removed, in %s', async (locale, wrote, asked) => {
        mockLocale = locale;
        const nameless = { id: 'ag-1', name: null };
        routes({ [`GET ${BASE}/activity`]: { body: { items: [change('a-1', { byAgent: nameless })], pageInfo: { hasNextPage: false } } } });
        render(
            <GuestView>
                <ActivityPanel workItemId={ITEM} />
                <AskedLine asked={{ ...nameless, sessionId: 'se-1' }} />
            </GuestView>,
        );
        await waitFor(() => expect(screen.getByRole('listitem')).toHaveTextContent(wrote));
        expect(screen.getByText(asked)).toBeInTheDocument();
    });
});
