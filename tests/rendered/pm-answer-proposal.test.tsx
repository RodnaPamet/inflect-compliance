/**
 * An answer an agent drafted (Islestone module 7.8a), rendered in English and
 * Bulgarian over the real catalogues.
 *
 *   - In the review, through the panel that the review queue, a work item's page
 *     and the assistant's card all mount: the question, the text, and each source
 *     with its link and its line; a plain warning for one the reader cannot see,
 *     for one that changed, and for a question that is no longer open; and the
 *     whole of it in plain lines where the drawing cannot be had, with Approve
 *     below it either way.
 *   - Under the posted comment and the pinned answer: that an agent drafted it,
 *     what it rests on, and how many of those the reader cannot see.
 */
import '@testing-library/jest-dom';
import { render as renderUi, screen, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import * as React from 'react';
import { SWRConfig } from 'swr';

type Language = 'en' | 'bg';
let mockLocale: Language = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => '/t/acme/pm/work-items/ENG-1', useSearchParams: () => new URLSearchParams() };
});

import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

import { ProposalDiffPanel } from '@/components/agentic/ProposalDiffPanel';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { PinnedAnswer } from '@/components/pm/work-items/detail/AnswerControls';
import { CommentsPanel } from '@/components/pm/work-items/detail/collab-panels';
import type { ProposalDiff } from '@/lib/agentic/proposal-diff-status';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { DraftedAnswer } from '@/lib/pm/answer/types';
import type { CommentRow, WorkItemDetailData } from '@/lib/pm/work-items/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

import { answerDiff, answerOf, commentSource, itemSource, LONG_WORD, MARKUP, pageSource, unseenSource } from '../helpers/pm-answer';

const messages = () => ({ en, bg })[mockLocale];
const says = () => messages().modules.pm.answerProposal;
const under = () => messages().modules.pm.workItems.answer;

function render(ui: React.ReactElement) {
    const config = { states: [], types: [], labels: [], projects: [], teams: [], cycles: [], milestones: [] } as unknown as React.ComponentProps<typeof WorkConfigProvider>['config'];
    return renderUi(ui, {
        wrapper: ({ children }: { children: React.ReactNode }) => (
            <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
                <TenantProvider
                    value={{
                        userId: 'u-ada', tenantId: 't-1', tenantSlug: 'acme', tenantName: 'Acme', role: 'EDITOR', membershipRole: 'EDITOR',
                        permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: true },
                        appPermissions: withModuleRoles(getPermissionsForRole('EDITOR'), { PM: 'MEMBER' } as never),
                        modules: { processCanvas: false, pm: true },
                    }}
                >
                    <KeyboardShortcutProvider>
                        <WorkConfigProvider config={config} affordances={{} as never}>
                            {children}
                        </WorkConfigProvider>
                    </KeyboardShortcutProvider>
                </TenantProvider>
            </SWRConfig>
        ),
    });
}
const show = (diff: ProposalDiff) => render(<ProposalDiffPanel proposalId="p1" diff={diff} approveAction={<button type="button">Approve</button>} />);
const source = (n: number) => screen.getByTestId(`pm-answer-source-${n}`);

beforeEach(() => {
    mockLocale = 'en';
});

describe.each(['en', 'bg'] as const)('in %s', (language) => {
    beforeEach(() => {
        mockLocale = language;
    });

    describe('the review', () => {
        it('shows the question, the text whole, and each source with a way to open it and its line', async () => {
            const { container } = show(answerDiff(answerOf()));
            const drawn = await screen.findByTestId('pm-answer');
            expect(within(drawn).getByRole('link', { name: 'ENG-1 How long does a refund take?' })).toHaveAttribute('href', '/t/acme/pm/work-items/ENG-1');
            expect(drawn).toHaveTextContent('До 14 дни. Over Easter add two days.');

            const list = within(drawn).getByRole('list', { name: says().restsOn });
            expect(within(list).getAllByRole('listitem')).toHaveLength(3);
            expect(within(source(1)).getByRole('link')).toHaveAttribute('href', '/t/acme/pm/work-items/ENG-2');
            expect(source(1)).toHaveTextContent(`${language === 'en' ? '“' : '„'}Paid within 14 days.`);
            expect(source(1)).not.toHaveTextContent(says().fromComment);
            expect(source(2)).toHaveTextContent(says().fromComment);
            expect(within(source(3)).getByRole('link', { name: `${says().page} Наръчник на счетоводството` })).toHaveAttribute('href', '/t/acme/pm/pages/pg1');
            // A record's text is text, whole, and never markup; a key stays in one piece.
            expect(drawn).toHaveTextContent(MARKUP);
            expect(drawn).toHaveTextContent(LONG_WORD);
            expect(container.querySelector('img')).toBeNull();
            expect(within(source(1)).getByText('ENG-2')).toHaveClass('whitespace-nowrap');

            // Nothing speaks against it, and what approving does not do is said above Approve.
            for (const absent of [says().changed, says().changedSource, says().unseenSource]) expect(drawn).not.toHaveTextContent(absent);
            expect(screen.getByTestId('proposal-approval-note-p1')).toHaveTextContent(messages().agents.proposals.approvalNote.PM_answer);
            expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
            expect(await axe(container)).toHaveNoViolations();
        });

        it('says plainly that the agent used something this reader cannot see, and that something changed', async () => {
            const { container } = show(answerDiff(answerOf({ sources: [itemSource, unseenSource, { ...commentSource, stands: false }, { seen: null, stands: false }] })));
            const drawn = await screen.findByTestId('pm-answer');
            expect(drawn).toHaveTextContent(language === 'en' ? 'The agent used 2 sources that you cannot see.' : 'Агентът е използвал 2 източника, които не виждате.');
            expect(drawn).toHaveTextContent(says().changed);
            expect(source(2)).toHaveTextContent(says().unseenSource);
            expect(within(source(2)).queryByRole('link')).toBeNull();
            expect(source(2)).not.toHaveTextContent(says().changedSource);
            expect(source(3)).toHaveTextContent(says().changedSource);
            for (const text of [says().unseenSource, says().changedSource]) expect(source(4)).toHaveTextContent(text);
            expect(await axe(container)).toHaveNoViolations();
        });

        it('names what the draft says and no source they can open holds, above the sources, and nothing where all of it stands (gate H7)', async () => {
            const { container, unmount } = show(answerDiff(answerOf({ nowhere: ['30', '15 March 2027'] })));
            const note = await screen.findByTestId('pm-answer-nowhere');
            expect(note).toHaveTextContent(says().nowhere.replace('{said}', '30, 15 March 2027'));
            expect(note.compareDocumentPosition(screen.getByRole('list', { name: says().restsOn })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
            expect(await axe(container)).toHaveNoViolations();
            unmount();
            show(answerDiff(answerOf()));
            await screen.findByTestId('pm-answer');
            expect(screen.queryByTestId('pm-answer-nowhere')).toBeNull();
        });

        it.each(['CLOSED', 'ANSWERED', 'UNSEEN'] as const)('says that the question is no longer open: %s', async (question) => {
            const { container } = show(answerDiff(answerOf({ question })));
            const drawn = await screen.findByTestId('pm-answer');
            expect(drawn).toHaveTextContent(says().standing[question]);
            expect(drawn).toHaveTextContent('ENG-1 How long does a refund take?');
            // Nobody is led to a page that is not there for them.
            expect(within(drawn).queryByRole('link', { name: /ENG-1/ }) === null).toBe(question === 'UNSEEN');
            expect(await axe(container)).toHaveNoViolations();
        });

        it('stands in plain lines where it cannot be drawn', async () => {
            const answer = answerOf({ sources: [itemSource, unseenSource, pageSource] });
            // What a server of a later release might send.
            const { container } = show(answerDiff(answer, { modulePreview: { module: 'PM', action: 'answer', payload: { ...answer, mood: 'sure' } } }));
            const list = await screen.findByTestId('proposal-diff-content-p1');
            expect(screen.queryByTestId('pm-answer')).toBeNull();
            for (const text of ['ENG-1 How long does a refund take?', 'Over Easter add two days.', 'ENG-2 Refund rules', 'Наръчник на счетоводството', '—', MARKUP]) expect(list).toHaveTextContent(text);
            expect(list).toHaveTextContent(messages().agents.proposals.field.draft);
            expect(list).toHaveTextContent(messages().agents.proposals.field.sources);
            expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
            expect(await axe(container)).toHaveNoViolations();
        });
    });

    describe('the comment it became', () => {
        const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
        const drafted = (over: Partial<DraftedAnswer> = {}): DraftedAnswer => ({
            agent: 'Helper',
            records: [{ type: 'WorkItem', id: 'w2', key: 'ENG-2', title: 'Refund rules' }, { type: 'Page', id: 'pg1', key: null, title: LONG_WORD }],
            unseen: 0,
            ...over,
        });
        const comment = (id: string, over: Partial<CommentRow>): CommentRow =>
            ({ id, workItemId: 'w1', authorUserId: 'u-ada', body: doc('Within 14 days.'), mentions: [], editedAt: null, createdAt: '2027-03-01T09:00:00.000Z', affordances: { edit: false, delete: false, markAnswer: true, isAnswer: false }, ...over }) as unknown as CommentRow;
        const item = (over: Partial<WorkItemDetailData> = {}) => ({ id: 'w1', key: 'ENG-1', version: 3, assigneeId: null, stateCategory: 'STARTED', delegate: null, labelIds: [], ...over }) as unknown as WorkItemDetailData;
        const unseenLine = (n: number) => (language === 'en' ? `${n} source${n === 1 ? '' : 's'} you cannot see` : `${n} източни${n === 1 ? 'к, който' : 'ка, които'} не виждате`);

        it('says who drafted it and what it rests on; any other comment says nothing of the kind', async () => {
            const comments = [comment('c1', { drafted: drafted({ unseen: 2 }) }), comment('c2', { drafted: drafted({ agent: null, records: [], unseen: 1 }) }), comment('c3', { drafted: null })];
            global.fetch = jest.fn(async (input: RequestInfo | URL) => {
                const body = String(input).includes('/comments') ? { items: comments, pageInfo: { hasNextPage: false } } : [];
                return { ok: true, status: 200, url: String(input), headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) } as Response;
            }) as unknown as typeof fetch;
            const { container } = render(<CommentsPanel item={item()} canComment={false} answer={{ commentId: null, onMark: () => {} }} />);
            const [first, second] = await screen.findAllByTestId('pm-drafted-answer');
            expect(first).toHaveTextContent(under().drafted.replace('{agent}', 'Helper'));
            const list = within(first!).getByRole('list', { name: under().restsOn });
            expect(within(list).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/t/acme/pm/work-items/ENG-2', '/t/acme/pm/pages/pg1']);
            expect(list).toHaveTextContent(unseenLine(2));
            // The assistant is no agent with a name.
            expect(second).toHaveTextContent(under().draftedByAgent);
            expect(within(second!).queryByRole('link')).toBeNull();
            expect(second).toHaveTextContent(unseenLine(1));
            expect(screen.getAllByTestId('pm-drafted-answer')).toHaveLength(2);
            expect(await axe(container)).toHaveNoViolations();
        });

        it('says so where it is pinned as the answer', async () => {
            const answered = item({ answer: { id: 'c1', authorUserId: 'u-ada', body: doc('Within 14 days.') as never, mentions: [], drafted: drafted(), editedAt: null, createdAt: '2027-03-01T09:00:00.000Z' } });
            const { container } = render(<PinnedAnswer item={answered} row={answered as never} canEdit={false} />);
            expect(within(screen.getByRole('region', { name: under().title })).getByRole('list', { name: under().restsOn })).toHaveTextContent('ENG-2 Refund rules');
            expect(await axe(container)).toHaveNoViolations();
        });
    });
});
