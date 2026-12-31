/**
 * An agent asked by a comment on a work item (Islestone module 6.3d), rendered.
 *
 *   - The comment, the edit box and the Activity show the agent by the name the
 *     server gives with the comment; a name it does not vouch for is plain text.
 *   - `@` in a new comment lists the agents after the people, under a heading,
 *     for whoever may hand the item to one: read when the `@` is written, chosen
 *     by keyboard as a person is, and no longer offered once the text names one.
 *     An edit, a closed item and somebody who may not see people alone.
 *   - The box says what posting will do with the agent it names, and keeps the
 *     text when the server refuses.
 *   - A posted comment leads to the session, and a session's entry to its comment
 *     while that is there (the two together: `pm-work-item-detail.test.tsx`).
 *
 * Queries are by role and label, in English and in Bulgarian, with jest-axe.
 */
import * as React from 'react';
import { act, fireEvent, render as renderUi, screen, waitFor, within } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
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
import { DelegatePanel } from '@/components/pm/work-items/detail/DelegatePanel';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { ItemTextDocument } from '@/lib/pm/item-text';
import type { DelegateEntryDto, DelegateSessionDto, WorkItemDelegateDto } from '@/lib/pm/delegate/types';
import type { CommentRow, WorkItemDetailData } from '@/lib/pm/work-items/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

const ITEM = 'wi-1';
const COMMENTS = `/pm/work-items/${ITEM}/comments`;
const DELEGATE = `/pm/work-items/${ITEM}/delegate`;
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

const AGENTS = [
    { id: 'ag-1', name: 'Helper', ownerUserId: 'u-ada', runsHere: true },
    { id: 'ag-2', name: 'Backlog keeper', ownerUserId: 'u-ada', runsHere: false },
];
const session = (over: Partial<DelegateSessionDto> = {}): DelegateSessionDto => ({
    id: 'se-1',
    agent: { id: 'ag-1', name: 'Helper' },
    status: 'ACTIVE',
    startedByUserId: 'u-ada',
    startedByRule: null,
    createdAt: new Date('2026-12-03T08:00:00.000Z'),
    pickedUpAt: null,
    lastSignAt: null,
    endedAt: null,
    endReason: null,
    endedByUserId: null,
    entries: [],
    earlierEntries: 0,
    runsHere: true,
    run: null,
    tokensUsed: null,
    startRefusal: null,
    ...over,
});
const delegateOf = (sessions: DelegateSessionDto[] = [], may = true): WorkItemDelegateDto => ({
    delegate: sessions[0] ? { ...sessions[0].agent, ready: true } : null,
    sessions,
    proposals: [],
    affordances: { delegate: may, steer: may, decide: may },
});
const item = (over: Partial<WorkItemDetailData> = {}) => ({ id: ITEM, key: 'WEB-1', version: 3, assigneeId: 'u-ada', stateCategory: 'STARTED', delegate: null, labelIds: [], ...over }) as unknown as WorkItemDetailData;

type Answer = { status?: number; body: unknown };

/** The routes the panels call, each with its answer, and every call they made. */
function routes(more: Record<string, Answer | (() => Answer)>) {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const all: Record<string, Answer | (() => Answer)> = { 'GET /pm/members': { body: PEOPLE }, 'GET /pm/delegates': { body: { items: AGENTS } }, [`GET ${COMMENTS}`]: { body: { items: [], pageInfo: { hasNextPage: false } } }, [`GET ${DELEGATE}`]: { body: delegateOf() }, ...more };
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

function render(ui: React.ReactElement, { assign = true }: { assign?: boolean } = {}) {
    const config = { states: [], types: [], labels: [], projects: [], teams: [], cycles: [], milestones: [] } as unknown as React.ComponentProps<typeof WorkConfigProvider>['config'];
    const affordances = { assign } as React.ComponentProps<typeof WorkConfigProvider>['affordances'];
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

const panel = (over: Partial<WorkItemDetailData> = {}, onOpenSession?: (id: string) => void) => (
    <CommentsPanel item={item(over)} canComment answer={{ commentId: null, onMark: jest.fn() }} onOpenSession={onOpenSession} />
);

const write = (box: HTMLElement, said: string) => act(async () => void (box as HTMLElement & { editor: Editor }).editor.commands.insertContent(said));
const press = (box: HTMLElement, key: string) => act(async () => void fireEvent.keyDown(box, { key }));
const offered = () => screen.queryAllByRole('option').map((o) => o.textContent);
/** Open the box of a new comment. */
async function begin(label = 'Write a comment'): Promise<HTMLElement> {
    await act(async () => void fireEvent.click(await screen.findByRole('button', { name: label })));
    return screen.findByRole('textbox', { name: label });
}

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
            [`GET ${COMMENTS}`]: { body: { items: [vouched, claimed], pageInfo: { hasNextPage: false } } },
            [`GET /pm/work-items/${ITEM}/activity`]: { body: { items: [{ kind: 'comment', id: 'co-1', actorUserId: 'u-ada', createdAt: vouched.createdAt, comment: { id: 'co-1', body: vouched.body, askedAgent: vouched.askedAgent } }], pageInfo: { hasNextPage: false } } },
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
    const { of } = routes({ [`GET ${COMMENTS}`]: { body: { items: [comment()], pageInfo: { hasNextPage: false } } }, [`PATCH ${COMMENTS}/co-1`]: { body: { id: 'co-1', edited: true } } });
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

const POSTED = { [`POST ${COMMENTS}`]: { status: 201, body: {} } };

describe('the agents a new comment may ask', () => {
    it('follow the people under a heading, are read when an @ is written, and are chosen by keyboard like a person', async () => {
        const { of } = routes(POSTED);
        render(panel());
        const box = await begin();
        await waitFor(() => expect(of(`GET ${DELEGATE}`)).toHaveLength(1));
        await write(box, 'Dear all, ');
        expect(of('GET /pm/delegates')).toHaveLength(0);
        await write(box, '@');
        await waitFor(() => expect(offered()).toEqual(['Ada Owner', 'Bob Builder', 'Helper', 'Backlog keeper']));
        expect(of('GET /pm/delegates')).toHaveLength(1);
        const list = screen.getByRole('listbox', { name: 'People to mention and agents to ask' });
        const group = within(list).getByRole('group', { name: 'Agents' });
        expect(within(group).getAllByRole('option').map((o) => o.textContent)).toEqual(['Helper', 'Backlog keeper']);
        expect(await axe(list)).toHaveNoViolations();

        // The text box names the selected one, over the heading and round to the first person.
        const selected = () => screen.getByRole('option', { selected: true });
        for (const name of ['Bob Builder', 'Helper', 'Backlog keeper', 'Ada Owner', 'Bob Builder', 'Helper']) {
            await press(box, 'ArrowDown');
            expect(selected()).toHaveTextContent(name);
            expect(box).toHaveAttribute('aria-activedescendant', selected().id);
        }
        await press(box, 'Enter');
        expect(offered()).toEqual([]);
        expect(box).toHaveTextContent('Dear all, @Helper');
        // It names one now, so the next @ lists people alone.
        await write(box, 'and @');
        expect(offered()).toEqual(['Ada Owner', 'Bob Builder']);
        expect(screen.getByRole('listbox', { name: 'People to mention' })).toBeInTheDocument();
        await press(box, 'Enter');
        fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
        await waitFor(() => expect(of(`POST ${COMMENTS}`)).toHaveLength(1));
        expect(of(`POST ${COMMENTS}`)[0]!.body).toEqual({ body: doc(words('Dear all, '), agentChip(), words(' and '), { type: 'personMention', attrs: { id: 'u-ada' } }, words(' ')) });
        // The item has an agent now, so whoever shows it reads it again.
        await waitFor(() => expect(of(`GET ${DELEGATE}`).length).toBeGreaterThan(1));
    });

    it('are found by a part of their name, and by a click', async () => {
        routes({});
        render(panel());
        const box = await begin();
        await write(box, '@keep');
        await waitFor(() => expect(offered()).toEqual(['Backlog keeper']));
        await act(async () => void fireEvent.mouseDown(screen.getByRole('option')));
        expect(box).toHaveTextContent('@Backlog keeper');
    });

    it.each([
        ['somebody who may not hand work over', { [`GET ${DELEGATE}`]: { body: delegateOf([], false) } }, {}],
        ['a closed item', {}, { stateCategory: 'DONE' }],
    ] as Array<[string, Record<string, Answer>, Partial<WorkItemDetailData>]>)('are not offered to %s', async (_who, more, over) => {
        const { of } = routes(more);
        render(panel(over));
        const box = await begin();
        await waitFor(() => expect(of(`GET ${DELEGATE}`)).toHaveLength(1));
        await write(box, '@');
        await waitFor(() => expect(offered()).toEqual(['Ada Owner', 'Bob Builder']));
        expect(of('GET /pm/delegates')).toHaveLength(0);
        expect(screen.queryByTestId('pm-comment-ask-note')).toBeNull();
    });

    it('are not offered in an edit, which asks nobody', async () => {
        const { of } = routes({ [`GET ${COMMENTS}`]: { body: { items: [comment({ askedAgent: null, body: doc(words('Hello ')) })], pageInfo: { hasNextPage: false } } } });
        render(panel());
        await act(async () => void fireEvent.click(await screen.findByRole('button', { name: 'Edit' })));
        const box = await screen.findByRole('textbox', { name: 'Edit comment' });
        await write(box, '@');
        await waitFor(() => expect(offered()).toEqual(['Ada Owner', 'Bob Builder']));
        expect(of('GET /pm/delegates')).toHaveLength(0);
    });

    it('a pasted agent stays only where it could be picked, one a comment', async () => {
        routes({});
        render(panel());
        const box = await begin();
        const { editor } = box as HTMLElement & { editor: Editor };
        const chipHtml = (id: string) => `<span data-agent-mention="" data-id="${id}"></span>`;
        // jsdom has no ClipboardEvent, which the editor would make itself.
        const paste = (html: string) => act(async () => void editor.view.pasteHTML(`<p>${html} go</p>`, new Event('paste') as ClipboardEvent));
        const named = () => (JSON.stringify(editor.getJSON()).match(/ag-\d/g) ?? []).join();
        await write(box, '@');
        await waitFor(() => expect(offered()).toContain('Helper'));
        await act(async () => void editor.commands.clearContent());
        await paste(chipHtml('ag-9'));
        expect(named()).toBe('');
        await paste(chipHtml('ag-2') + chipHtml('ag-1'));
        expect(named()).toBe('ag-2');
        await paste(chipHtml('ag-1') + chipHtml('ag-2'));
        expect(named()).toBe('ag-2,ag-2');
    });
});

const NOTES = {
    en: {
        starts: 'Helper starts on this item when you post.',
        nextMonth: 'Helper cannot start now: the AI that the plan includes is used up for this month. It can start again from the first day of next month (UTC).',
        picksUp: 'Backlog keeper works elsewhere and picks this item up when it next looks for work.',
        yours: 'Nobody is assigned to this item, so it will be assigned to you: a person always answers for the work.',
        needsAssignee: 'Nobody is assigned to this item. Assign somebody first: a person always answers for the work.',
        held: 'Backlog keeper is working on this item. Stop it first, or take the agent out of your comment.',
        gets: 'Helper is working on this item and will get your comment as a message.',
        later: 'The agent reads your message when its current run ends.',
        guard: 'Helper was stopped by the safety check and reads nothing more, unless an administrator lets its run go on.',
    },
    bg: {
        starts: 'Helper започва работа по елемента, щом публикувате коментара.',
        nextMonth: 'Helper не може да започне сега: включеният в плана ИИ за този месец е изчерпан. Отново може да започне от първо число на следващия месец (UTC).',
        picksUp: 'Backlog keeper работи другаде и ще поеме елемента, когато следващия път провери за работа.',
        yours: 'Елементът няма изпълнител, затова ще бъде възложен на вас: за работата винаги отговаря човек.',
        needsAssignee: 'Елементът няма изпълнител. Първо го възложете на някого: за работата винаги отговаря човек.',
        held: 'Backlog keeper работи по този елемент. Първо го спрете или премахнете агента от коментара си.',
        gets: 'Helper работи по този елемент и ще получи коментара ви като съобщение.',
        later: 'Агентът ще прочете съобщението ви, когато текущото му изпълнение приключи.',
        guard: 'Проверката за безопасност спря Helper и той няма да прочете нищо повече, освен ако администратор не позволи на изпълнението му да продължи.',
    },
} as const;

describe.each(['en', 'bg'] as const)('what the box says of the agent it names, in %s', (locale) => {
    beforeEach(() => {
        mockLocale = locale;
    });
    const N = NOTES[locale];

    it('the month’s AI used up, before the comment is posted', async () => {
        routes({ 'GET /pm/delegates': { body: { items: AGENTS.map((a) => (a.runsHere ? { ...a, monthUsedUp: true } : a)) } } });
        render(panel());
        const box = await begin(locale === 'en' ? 'Write a comment' : 'Напишете коментар');
        await write(box, '@Hel');
        await waitFor(() => expect(offered()).toHaveLength(1));
        await press(box, 'Enter');
        expect(await screen.findByText(N.nextMonth)).toBeInTheDocument();
        expect(screen.queryByText(N.starts)).toBeNull();
    });

    const byKeeper = session({ agent: { id: 'ag-2', name: 'Backlog keeper' }, runsHere: false });

    it.each([
        ['one that runs here', 'Hel', {}, delegateOf(), true, [N.starts]],
        ['one that works elsewhere', 'keep', {}, delegateOf(), true, [N.picksUp]],
        ['an item nobody is assigned to', 'Hel', { assigneeId: null }, delegateOf(), true, [N.starts, N.yours]],
        ['one that somebody else must assign', 'Hel', { assigneeId: null }, delegateOf(), false, [N.needsAssignee]],
        ['another agent at work', 'Hel', {}, delegateOf([byKeeper]), true, [N.held]],
        ['the same agent at work', 'Hel', {}, delegateOf([session({ run: { id: null, state: 'WORKING' } })]), true, [N.gets, N.later]],
        ['the same agent, stopped by the safety check', 'Hel', {}, delegateOf([session({ run: { id: null, state: 'HELD_BY_GUARD' } })]), true, [N.guard]],
        ['the same agent waiting for an answer', 'Hel', {}, delegateOf([session({ status: 'AWAITING_INPUT' })]), true, [N.gets]],
        ['an agent whose session has ended', 'Hel', {}, delegateOf([session({ status: 'COMPLETE', endReason: 'FINISHED', endedAt: new Date('2026-12-03T09:00:00.000Z') })]), true, [N.starts]],
    ] as Array<[string, string, Partial<WorkItemDetailData>, WorkItemDelegateDto, boolean, string[]]>)('%s', async (_case, query, over, delegate, assign, said) => {
        routes({ [`GET ${DELEGATE}`]: { body: delegate } });
        const { container } = render(panel(over), { assign });
        const box = await begin(locale === 'en' ? 'Write a comment' : 'Напишете коментар');
        const note = await screen.findByRole('status');
        expect(note).toBeEmptyDOMElement();
        await write(box, `@${query}`);
        await waitFor(() => expect(offered()).toHaveLength(1));
        await press(box, 'Enter');
        expect([...note.querySelectorAll('p')].map((p) => p.textContent)).toEqual(said);
        expect(await axe(container)).toHaveNoViolations();
        // Taken out again, there is nothing to say.
        await act(async () => void (box as HTMLElement & { editor: Editor }).editor.commands.clearContent());
        expect(note).toBeEmptyDOMElement();
    });
});

it('keeps the text and says why when the server refuses, and then what it learned of the item', async () => {
    const message = 'Another agent is working on this item. Stop it first, or take the agent out of your comment.';
    let taken = false;
    const { of } = routes({
        [`GET ${DELEGATE}`]: () => ({ body: delegateOf(taken ? [session({ agent: { id: 'ag-2', name: 'Backlog keeper' } })] : []) }),
        [`POST ${COMMENTS}`]: () => {
            taken = true;
            return { status: 409, body: { error: { code: 'CONFLICT', message, details: { reason: 'DELEGATE_HELD' } } } };
        },
    });
    render(panel());
    const box = await begin();
    await write(box, '@Hel');
    await waitFor(() => expect(offered()).toEqual(['Helper']));
    await press(box, 'Enter');
    await write(box, 'go on');
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(of(`POST ${COMMENTS}`)).toHaveLength(1);
    expect(box).toHaveTextContent('@Helper go on');
    expect(await screen.findByText(NOTES.en.held)).toBeInTheDocument();
});

describe.each([
    ['en', 'Asked Helper', 'Asked an agent that has been removed since', 'Open the agent session', 'In a comment', 'Open the comment', 'In a comment that has been deleted'],
    ['bg', 'Възложено на Helper', 'Възложено на агент, който вече е премахнат', 'Отваряне на сесията на агента', 'В коментар', 'Отваряне на коментара', 'В изтрит коментар'],
] as const)('a comment and the session it asked lead to each other, in %s', (locale, asked, askedRemoved, openSession, inComment, openComment, inDeleted) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it('from the comment', async () => {
        const quiet = comment({ id: 'co-2', askedAgent: null, body: doc(words('Thanks')) });
        // The words may have been edited since: whom it asked stands beside them.
        const edited = comment({ id: 'co-3', body: doc(words('Never mind')), askedAgent: { id: 'ag-3', name: null, sessionId: 'se-3' } });
        routes({ [`GET ${COMMENTS}`]: { body: { items: [comment(), quiet, edited], pageInfo: { hasNextPage: false } } } });
        const onOpenSession = jest.fn();
        const { container } = render(panel({}, onOpenSession));
        const row = (await screen.findByText(asked)).closest('li')!;
        fireEvent.click(within(row).getByRole('button', { name: openSession }));
        expect(onOpenSession).toHaveBeenCalledWith('se-1');
        expect(screen.getByText(askedRemoved).closest('li')).toHaveTextContent('Never mind');
        expect(within(screen.getByText('Thanks').closest('li')!).queryByRole('button', { name: openSession })).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('from the session, while the comment is there', async () => {
        const entry = (seq: number, over: Partial<DelegateEntryDto>): DelegateEntryDto => ({ id: `en-${seq}`, seq, kind: 'PROMPT', text: `Word ${seq}`, authorUserId: 'u-bob', proposalId: null, commentId: null, commentDeleted: false, createdAt: new Date('2026-12-03T09:00:00.000Z'), ...over });
        const entries = [entry(1, { commentId: 'co-1' }), entry(2, { commentId: 'co-2', commentDeleted: true }), entry(3, {})];
        routes({ [`GET ${DELEGATE}`]: { body: delegateOf([session({ entries })]) } });
        const onOpenComment = jest.fn();
        const { container } = render(<DelegatePanel item={item()} onOpenComment={onOpenComment} />);
        const [there, gone, sent] = await screen.findAllByText(/^Word \d$/).then((found) => found.map((el) => el.closest('li')!));
        expect(within(there!).getByText(inComment)).toBeInTheDocument();
        fireEvent.click(within(there!).getByRole('button', { name: openComment }));
        expect(onOpenComment).toHaveBeenCalledWith('co-1');
        expect(within(gone!).getByText(inDeleted)).toBeInTheDocument();
        expect(within(gone!).queryByRole('button')).toBeNull();
        expect(sent).not.toHaveTextContent(inComment);
        expect(await axe(container)).toHaveNoViolations();
    });
});
