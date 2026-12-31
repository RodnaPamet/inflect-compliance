/**
 * What the assistant suggested, decided below its answer (Islestone module
 * 6.4c), in English and Bulgarian over the real catalogues: the change before
 * the button, the outcome after it with the way to the item, what a refusal and
 * a lost answer leave on screen, and the review queue's note where the module's
 * card cannot be had.
 *
 * As in `pm-assistant-records.test.tsx`, `fetch` answers with a real stream and
 * the real hook reads it; the module's own routes answer beside it.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import React from 'react';
import { ReadableStream } from 'node:stream/web';
import { SWRConfig } from 'swr';

type Language = 'en' | 'bg';
let mockLocale: Language = 'en';

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), forward: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/t/acme/controls', useRouter: () => router };
});
// The product's link without its router: what it is asked for, and what a click on it does here.
jest.mock('next/link', () => ({
    __esModule: true,
    default: ({ prefetch: _prefetch, onClick, children, ...rest }: React.ComponentProps<'a'> & { prefetch?: boolean }) => (
        <a
            {...rest}
            onClick={(e) => {
                onClick?.(e);
                e.preventDefault();
            }}
        >
            {children}
        </a>
    ),
}));

import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

import type { AssistantStreamEvent } from '@/app-layer/ai/assistant/stream-events';
import { AssistantLauncher } from '@/components/assistant/AssistantLauncher';
import { AssistantOpenProvider } from '@/components/assistant/assistant-open-context';
import { AssistantPageContextProvider } from '@/components/assistant/assistant-page-context';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import type { ModuleProposalReview } from '@/lib/modules/agent-proposal-view';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { SuggestionDto } from '@/lib/pm/suggestions/types';
import { TenantProvider, type TenantContextValue } from '@/lib/tenant-context-provider';
import { planDiff, planOf } from '../helpers/pm-plan';
import { changeDiff, changeOf } from '../helpers/pm-schedule-change';

const words = () => ({ en, bg })[mockLocale];
const says = () => words().modules.pm.assistant.suggestions;
const LONG = 'Преработване_на_формата_за_вход_без_нито_едно_място_за_пренасяне'.repeat(2);
const at = new Date('2026-12-03T09:00:00.000Z');

const tenant = (role: 'EDITOR' | 'ADMIN'): TenantContextValue => ({
    userId: 'user-1',
    tenantId: 'tenant-1',
    tenantSlug: 'acme',
    tenantName: 'Acme',
    role: role as TenantContextValue['role'],
    permissions: { canRead: true, canWrite: true, canAdmin: role === 'ADMIN', canAudit: false, canExport: true },
    appPermissions: withModuleRoles(getPermissionsForRole(role), { PM: 'MEMBER' }),
    modules: { processCanvas: true, pm: true },
    assistant: { compliance: true, modules: ['PM'], proposes: true },
});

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
const ITEM = { id: 'wi-1', key: 'ENG-1', title: 'Order six boards' };
const suggestion = (id: string, over: Partial<SuggestionDto> = {}): SuggestionDto => ({
    id,
    sourceModule: 'PM',
    moduleAction: 'work_item_change',
    state: 'WAITING',
    decidedByUserId: null,
    decidedAt: null,
    madeForUserId: null,
    review: over.state && over.state !== 'WAITING' ? null : review(),
    mayDecide: true,
    made: false,
    item: { ...ITEM, title: 'Order boards' },
    ...over,
});
const approved = (id: string, over: Partial<SuggestionDto> = {}) => suggestion(id, { state: 'APPROVED', decidedByUserId: 'user-1', decidedAt: at, made: true, item: ITEM, ...over });
const queued = (id: string) => ({ id, kind: 'MODULE', status: 'PENDING', module: 'PM' as const });

type Reply = { status?: number; body: unknown } | 'lost';
type Answered = Extract<AssistantStreamEvent, { type: 'answer' }>;

/** The stream answers with `proposed`; the module's routes with `replies`, by method and path, the last one again and again. */
function answers(proposed: Pick<Answered, 'proposal' | 'proposals'>, replies: Record<string, Reply[]> = {}) {
    const events: AssistantStreamEvent[] = [{ type: 'answer', text: 'I suggested it.', ...proposed }, { type: 'done', truncatedAny: false }];
    const writes: string[] = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        const { pathname } = new URL(String(url), 'https://x.test');
        if (pathname.endsWith('/assistant/stream')) {
            const body = new ReadableStream({
                start(controller) {
                    for (const e of events) controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`));
                    controller.close();
                },
            });
            return { ok: true, status: 200, body };
        }
        const key = `${init?.method ?? 'GET'} ${pathname.replace('/api/t/acme', '')}`;
        if (!key.startsWith('GET')) writes.push(key);
        const left = replies[key] ?? [{ status: 404, body: { error: { code: 'NOT_FOUND', message: 'Not found' } } }];
        const reply = left.length > 1 ? left.shift()! : left[0]!;
        if (reply === 'lost') throw new TypeError('Failed to fetch');
        const text = JSON.stringify(reply.body);
        return { ok: (reply.status ?? 200) < 400, status: reply.status ?? 200, url: String(url), headers: new Headers(), json: async () => JSON.parse(text), text: async () => text };
    }) as unknown as typeof fetch;
    return writes;
}
const read = (...suggestions: SuggestionDto[]): Reply => ({ body: { suggestions } });
const READ = 'GET /pm/suggestions';
const APPROVE = 'POST /pm/suggestions/pr-1/approve';
const REJECT = 'POST /pm/suggestions/pr-1/reject';
const refusal = (status: number, message: string, details?: object): Reply => ({ status, body: { error: { code: 'X', message, details } } });
const requested = (part: string) => (global.fetch as jest.Mock).mock.calls.map(([url]) => String(url)).filter((url) => url.includes(part));

async function ask(role: 'EDITOR' | 'ADMIN' = 'EDITOR') {
    const view = render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <KeyboardShortcutProvider>
                <AssistantOpenProvider>
                    <TenantProvider value={tenant(role)}>
                        <AssistantPageContextProvider>
                            <AssistantLauncher />
                        </AssistantPageContextProvider>
                    </TenantProvider>
                </AssistantOpenProvider>
            </KeyboardShortcutProvider>
        </SWRConfig>,
    );
    fireEvent.click(screen.getByTestId('assistant-launcher'));
    const box = await screen.findByTestId<HTMLTextAreaElement>('assistant-input');
    fireEvent.change(box, { target: { value: 'q' } });
    fireEvent.submit(box.closest('form')!);
    await screen.findByTestId('assistant-answer');
    await waitFor(() => expect(box).toBeEnabled());
    return view;
}
const card = () => screen.findByTestId('pm-answer-suggestions');
const approveButton = () => screen.getByRole('button', { name: new RegExp(`^${words().agents.proposals.onPage.approveKind.replace('{kind}', '')}`) });
const rejectButton = () => screen.getByRole('button', { name: new RegExp(`^${words().agents.proposals.onPage.rejectKind.replace('{kind}', '')}`) });
const outcome = (id = 'pr-1') => screen.findByTestId(`pm-suggestion-${id}`);
/** A sentence of the catalogue up to its first placeholder. */
const start = (sentence: string) => sentence.split('{')[0]!;

beforeEach(() => {
    mockLocale = 'en';
});

describe.each(['en', 'bg'] as const)('in %s', (language) => {
    beforeEach(() => {
        mockLocale = language;
    });

    it('shows the change and, under it, Approve; then that it was approved, with the way to the item', async () => {
        const long = suggestion('pr-1', { review: review({ diff: { ...review().diff!, fields: [{ field: 'title', before: 'Order boards', after: LONG, changed: true, baseHasField: true }, { field: 'dueDate', before: null, after: '2027-01-20', changed: true, baseHasField: true }] } }) });
        const writes = answers({ proposals: [queued('pr-1')] }, { [READ]: [read(long)], [APPROVE]: [read(approved('pr-1'))] });
        const { baseElement } = await ask();
        expect(await card()).toHaveAccessibleName(says().label);
        expect(requested('/pm/suggestions?ids=pr-1')).toHaveLength(1);
        const diff = screen.getByTestId('proposal-diff-pr-1');
        expect(diff).toHaveTextContent(LONG);
        // A day as every other date here is written, not as it is stored.
        expect(diff).toHaveTextContent('20 Jan 2027');
        expect(within(diff).getByRole('button')).toBe(approveButton());
        expect(screen.getByText(says().from)).toBeInTheDocument();
        // One place says it, not two.
        expect(screen.queryByTestId('assistant-proposal-queued')).toBeNull();
        expect(await axe(baseElement)).toHaveNoViolations();

        approveButton().focus();
        fireEvent.click(approveButton());
        const done = await outcome();
        expect(writes).toEqual([APPROVE]);
        expect(done).toHaveTextContent(start(says().yours.APPROVED));
        expect(done).not.toHaveTextContent(says().unconfirmed);
        expect(within(done).getByRole('link')).toHaveAttribute('href', '/t/acme/pm/work-items/ENG-1');
        expect(within(done).getByRole('link')).toHaveTextContent('Order six boards');
        expect(screen.queryByTestId('proposal-diff-pr-1')).toBeNull();
        // The button that had the focus is gone, so what came of it takes it.
        await waitFor(() => expect(done).toHaveFocus());
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it('shows a whole plan as its own tree, and once it was made the way to its project (7.1a)', async () => {
        const project = { id: 'p1', keyPrefix: 'POR', name: 'Portal' };
        const plan = suggestion('pr-1', { moduleAction: 'plan', item: null, project, review: review({ diff: planDiff(planOf()) }) });
        const writes = answers({ proposals: [queued('pr-1')] }, { [READ]: [read(plan)], [APPROVE]: [read(approved('pr-1', { moduleAction: 'plan', item: null, project }))] });
        const { baseElement } = await ask();
        const drawn = await within(await card()).findByTestId('pm-plan');
        expect(within(drawn).getByTestId('pm-plan-item-1.2.1')).toHaveTextContent('Sign in');
        expect(approveButton()).toHaveAccessibleName(new RegExp(words().agents.proposals.moduleAction.PM_plan, 'i'));
        expect(await axe(baseElement)).toHaveNoViolations();

        fireEvent.click(approveButton());
        const done = await outcome();
        expect(writes).toEqual([APPROVE]);
        expect(within(done).getByRole('link')).toHaveAttribute('href', '/t/acme/pm/projects/POR');
        expect(within(done).getByRole('link')).toHaveTextContent('Portal');
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it('shows a change of a project’s dates as its own drawing, and once it was made the way to the project (7.5b)', async () => {
        const project = { id: 'p1', keyPrefix: 'POR', name: 'Portal' };
        const of = { moduleAction: 'schedule_change', item: null, project };
        const writes = answers({ proposals: [queued('pr-1')] }, { [READ]: [read(suggestion('pr-1', { ...of, review: review({ diff: changeDiff(changeOf()) }) }))], [APPROVE]: [refusal(409, 'ENG-1 changed since this was proposed.'), read(approved('pr-1', of))] });
        const { baseElement } = await ask();
        const drawn = await within(await card()).findByTestId('pm-schedule-change');
        expect(within(drawn).getByTestId('pm-schedule-moves')).toHaveTextContent('ENG-1 Sketch');
        expect(approveButton()).toHaveAccessibleName(new RegExp(words().agents.proposals.moduleAction.PM_schedule_change, 'i'));
        expect(await axe(baseElement)).toHaveNoViolations();

        fireEvent.click(approveButton());
        expect(await screen.findByRole('alert')).toHaveTextContent('ENG-1 changed since this was proposed.');
        fireEvent.click(approveButton());
        const done = await outcome();
        expect(writes).toEqual([APPROVE, APPROVE]);
        expect(within(done).getByRole('link')).toHaveAttribute('href', '/t/acme/pm/projects/POR');
        expect(within(done).getByRole('link')).toHaveTextContent('Portal');
    });

    it('says how each stands that waits no longer, and that one cannot be shown', async () => {
        answers(
            { proposals: ['pr-1', 'pr-2', 'pr-3', 'pr-4', 'pr-5', 'pr-6'].map(queued) },
            {
                [READ]: [
                    read(
                        suggestion('pr-1', { state: 'REJECTED', decidedByUserId: 'user-1', decidedAt: at }),
                        approved('pr-2', { decidedByUserId: 'user-2', item: null }),
                        suggestion('pr-3', { state: 'EXPIRED' }),
                        suggestion('pr-4', { state: 'HELD_BACK' }),
                        suggestion('pr-5', { review: null }),
                    ),
                ],
                'GET /pm/members': [{ body: [{ id: 'user-2', name: 'Мария', email: 'm@example.com' }] }],
            },
        );
        const { baseElement } = await ask();
        await card();
        expect(await outcome('pr-1')).toHaveTextContent(start(says().yours.REJECTED));
        await waitFor(() => expect(screen.getByTestId('pm-suggestion-pr-2')).toHaveTextContent('Мария'));
        expect(within(screen.getByTestId('pm-suggestion-pr-2')).queryByRole('link')).toBeNull();
        expect(screen.getByTestId('pm-suggestion-pr-3')).toHaveTextContent(says().outcome.EXPIRED);
        expect(screen.getByTestId('pm-suggestion-pr-4')).toHaveTextContent(says().outcome.HELD_BACK);
        expect(screen.getByText({ en: /^1 more suggestion waits/, bg: /^Чака още 1 предложение/ }[language])).toBeInTheDocument();
        expect(screen.getByText({ en: /^1 suggestion can't be shown/, bg: /^1 предложение не може/ }[language])).toBeInTheDocument();
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it('is read, with who decides it, where the person who asked may not', async () => {
        answers({ proposals: [queued('pr-1')] }, { [READ]: [read(suggestion('pr-1', { mayDecide: false }))] });
        await ask();
        const shown = await card();
        expect(shown).toHaveTextContent('Order six boards');
        expect(shown).toHaveTextContent(says().whoDecides);
        expect(within(shown).queryByRole('button')).toBeNull();
    });
});

describe('a decision', () => {
    it('rejects, and the person who moved on keeps their place', async () => {
        let arrive: () => void = () => undefined;
        const writes = answers({ proposals: [queued('pr-1')] }, { [READ]: [read(suggestion('pr-1'))], [REJECT]: [read(suggestion('pr-1', { state: 'REJECTED', decidedByUserId: 'user-1', decidedAt: at }))] });
        const reply = global.fetch;
        const held = new Promise<void>((done) => (arrive = done));
        global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
            if (String(url).endsWith('/reject')) await held;
            return reply(url, init);
        }) as unknown as typeof fetch;
        await ask();
        await card();
        fireEvent.click(rejectButton());
        const input = screen.getByTestId('assistant-input');
        input.focus();
        await act(async () => arrive());
        expect(await outcome()).toHaveTextContent('You rejected this on');
        expect(writes).toEqual([REJECT]);
        expect(input).toHaveFocus();
    });

    it('that was refused says why, in the queue’s words where it has them, and the suggestion waits on', async () => {
        answers({ proposals: [queued('pr-1')] }, { [READ]: [read(suggestion('pr-1'))], [APPROVE]: [refusal(403, 'x', { reason: 'MODULE_PROPOSAL_APPROVER_NEEDS_KEY' }), refusal(409, 'The work item has changed since.')] });
        await ask();
        await card();
        fireEvent.click(approveButton());
        expect(await screen.findByRole('alert')).toHaveTextContent('it needs the permission that change asks for');
        fireEvent.click(approveButton());
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The work item has changed since.'));
        expect(approveButton()).toBeEnabled();
    });

    it('whose write broke off is not told as done, and is read again a moment later', async () => {
        jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'], advanceTimers: true });
        try {
            answers(
                { proposals: [queued('pr-1')] },
                { [READ]: [read(suggestion('pr-1')), read(approved('pr-1', { made: false })), read(approved('pr-1'))], [APPROVE]: [refusal(500, 'Something went wrong.')] },
            );
            await ask();
            await card();
            fireEvent.click(approveButton());
            const done = await outcome();
            expect(done).toHaveTextContent(en.modules.pm.assistant.suggestions.unconfirmed);
            expect(done).toHaveTextContent('Something went wrong.');
            expect(within(done).getByRole('link')).toBeInTheDocument();
            await act(async () => void jest.advanceTimersByTime(5_000));
            await waitFor(() => expect(done).not.toHaveTextContent(en.modules.pm.assistant.suggestions.unconfirmed));
            expect(done).not.toHaveTextContent('Something went wrong.');
        } finally {
            jest.useRealTimers();
        }
    });

    it('whose answer was lost shows what became of it, or that nobody knows', async () => {
        answers({ proposals: [queued('pr-1')] }, { [READ]: [read(suggestion('pr-1')), read(suggestion('pr-1')), read(approved('pr-1'))], [APPROVE]: ['lost'] });
        await ask();
        await card();
        fireEvent.click(approveButton());
        expect(await screen.findByRole('alert')).toHaveTextContent(en.modules.pm.assistant.suggestions.answerLost);
        fireEvent.click(approveButton());
        const done = await outcome();
        expect(done).toHaveTextContent('You approved this on');
        expect(done).not.toHaveTextContent(en.modules.pm.assistant.suggestions.answerLost);
    });

    it('leads to the item, and the conversation is still there', async () => {
        answers({ proposals: [queued('pr-1')] }, { [READ]: [read(approved('pr-1'))] });
        await ask();
        fireEvent.click(within(await outcome()).getByRole('link'));
        expect(screen.getByTestId('assistant-launcher')).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(screen.getByTestId('assistant-launcher'));
        expect(await outcome()).toHaveTextContent('You approved this on');
    });

    it('is the queue’s for what the server withheld, and whoever may open that is led there', async () => {
        const withheld = () => answers({ proposals: [queued('pr-1')] }, { [READ]: [read(suggestion('pr-1', { review: review({ diff: null, withheld: 'SECRET' }) }))] });
        withheld();
        const first = await ask();
        const shown = await card();
        expect(shown).toHaveTextContent('seems to contain a password');
        // And is told who can, rather than left with a queue that will not open (6.4d).
        expect(shown).toHaveTextContent(en.agents.proposals.onPage.askAdministrator);
        expect(within(shown).queryByRole('button')).toBeNull();
        expect(within(shown).queryByRole('link')).toBeNull();
        first.unmount();
        withheld();
        await ask('ADMIN');
        expect(within(await card()).getByRole('link')).toHaveAttribute('href', '/t/acme/agents/proposals?proposal=pr-1');
        expect(await card()).not.toHaveTextContent(en.agents.proposals.onPage.askAdministrator);
    });
});

describe('the review queue’s note', () => {
    const note = () => screen.findByTestId('assistant-proposal-queued');

    it.each([
        ['a server of the release before, which names one and no module', { proposal: { id: 'pr-1', kind: 'MODULE', status: 'PENDING' } }],
        ['a proposal of the compliance register', { proposals: [{ id: 'pr-1', kind: 'RISK', status: 'PENDING' }] }],
        ['a module this build does not know', { proposals: [{ ...queued('pr-1'), module: 'HR' as never }] }],
    ])('stands for %s', async (_what, proposed) => {
        answers(proposed);
        await ask('ADMIN');
        expect(within(await note()).getByRole('link')).toHaveAttribute('href', '/t/acme/agents/proposals');
        expect(requested('/pm/')).toEqual([]);
    });

    it('sends nobody to a queue that would refuse them, and says who decides (6.4d)', async () => {
        answers({ proposals: [{ id: 'pr-1', kind: 'RISK', status: 'PENDING' }] });
        await ask('EDITOR');
        expect(await note()).toHaveTextContent(en.assistant.proposalQueuedElsewhere);
        expect(within(await note()).queryByRole('link')).toBeNull();
    });

    it('stands where the module’s read is refused, or is not there yet', async () => {
        answers({ proposals: [queued('pr-1')] });
        await ask();
        await note();
        expect(requested('/pm/suggestions')).not.toHaveLength(0);
        expect(screen.queryByTestId('pm-answer-suggestions')).toBeNull();
    });

    it('stands beside the card in a turn that proposed for both, and what was withheld is never called queued', async () => {
        answers({ proposals: [queued('pr-1'), { id: 'pr-2', kind: 'RISK', status: 'PENDING' }, { ...queued('pr-3'), status: 'QUARANTINED' }] }, { [READ]: [read(suggestion('pr-1'))] });
        await ask();
        await card();
        await note();
        expect(screen.getByTestId('assistant-proposal-quarantined')).toBeInTheDocument();
        expect(requested('/pm/suggestions?')).toEqual([expect.stringMatching(/ids=pr-1$/)]);
    });

    it('is not shown for what was withheld alone', async () => {
        answers({ proposals: [{ ...queued('pr-1'), status: 'QUARANTINED' }] });
        await ask();
        expect(await screen.findByTestId('assistant-proposal-quarantined')).toBeInTheDocument();
        expect(screen.queryByTestId('assistant-proposal-queued')).toBeNull();
        expect(requested('/pm/')).toEqual([]);
    });
});
