/**
 * What the assistant shows and links below and in an answer (Islestone module
 * 6.4b), in English and Bulgarian over the real catalogues: the keys the
 * server vouched for as links, a card of each item as the reader may see it
 * now, projects by name, the list the answer was read from, the written pages
 * and figures it rests on (6.4e), and the list somebody asked for (7.3).
 *
 * As in `assistant-sheet.test.tsx`, `fetch` answers with a real stream and the
 * real hook reads it; the module's own reads answer beside it.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
    default: ({ prefetch, onClick, children, ...rest }: React.ComponentProps<'a'> & { prefetch?: boolean }) => (
        <a
            {...rest}
            data-prefetch={String(prefetch)}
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

import type { AnswerRecords } from '@/app-layer/ai/assistant/records';
import type { AssistantStreamEvent } from '@/app-layer/ai/assistant/stream-events';
import { AssistantLauncher } from '@/components/assistant/AssistantLauncher';
import { AssistantOpenProvider } from '@/components/assistant/assistant-open-context';
import { AssistantPageContextProvider } from '@/components/assistant/assistant-page-context';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { ShownList } from '@/lib/pm/work-items/list-words';
import type { PageRefData } from '@/lib/pm/pages/types';
import type { WorkItemRef } from '@/lib/pm/work-items/refs';
import { TenantProvider, type TenantContextValue } from '@/lib/tenant-context-provider';

const words = () => ({ en, bg })[mockLocale];
const id = (n: number): string => `c${String(n).padStart(24, '0')}`;
const LONG = 'Преработване_на_формата_за_вход_без_нито_едно_място_за_пренасяне'.repeat(2);

const TENANT: TenantContextValue = {
    userId: 'user-1',
    tenantId: 'tenant-1',
    tenantSlug: 'acme',
    tenantName: 'Acme',
    role: 'ADMIN' as TenantContextValue['role'],
    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
    appPermissions: withModuleRoles(getPermissionsForRole('ADMIN'), { PM: 'MEMBER' }),
    modules: { processCanvas: true, pm: true },
    assistant: { compliance: true, modules: ['PM'], proposes: true },
};

const readable = (n: number, over: Partial<Extract<WorkItemRef, { access: 'read' }>> = {}): WorkItemRef => ({
    id: id(n),
    access: 'read',
    key: `ENG-${n}`,
    title: `Item ${n}`,
    stateName: 'In review',
    stateCategory: 'STARTED',
    assigneeId: null,
    dueDate: null,
    review: null,
    ...over,
});

interface Answers {
    refs?: WorkItemRef[];
    projects?: Array<{ id: string; name: string; keyPrefix: string }> | number;
    pages?: PageRefData[];
    /** What the address of a shown list reads as, or the status it is refused with. */
    list?: ShownList | number;
    /** Hold the module's reads until this settles. */
    until?: Promise<void>;
    /** What the server found in the answer and in nothing the turn read (gate H7). */
    notRead?: string[];
}

/** The stream answers `text` with `records`; the module's reads answer `answers`. */
function answer(text: string, records: AnswerRecords[], { refs = [], projects = [], pages = [], list = 404, until, notRead }: Answers = {}) {
    const events: AssistantStreamEvent[] = [{ type: 'answer', text }, ...(records.length > 0 ? [{ type: 'records' as const, records }] : []), ...(notRead ? [{ type: 'notRead' as const, said: notRead }] : []), { type: 'done', truncatedAny: false }];
    const json = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body });
    global.fetch = jest.fn(async (url: string) => {
        const path = String(url);
        if (path.endsWith('/assistant/stream')) {
            const body = new ReadableStream({
                start(controller) {
                    for (const e of events) controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`));
                    controller.close();
                },
            });
            return { ok: true, status: 200, body };
        }
        await until;
        if (path.includes('/pm/work-items/refs?')) {
            const asked = new URL(path, 'https://x.test').searchParams.get('ids')!.split(',');
            return json({ refs: asked.map((i) => refs.find((r) => r.id === i) ?? { id: i, access: 'none' }) });
        }
        if (path.includes('/pm/pages/refs?')) {
            const asked = new URL(path, 'https://x.test').searchParams.get('ids')!.split(',');
            return json({ refs: asked.map((i) => pages.find((r) => r.id === i) ?? { id: i, access: 'none' }) });
        }
        if (path.includes('/pm/work-items/shown-list?')) return typeof list === 'number' ? json({ error: { code: 'NOT_FOUND', message: 'no' } }, list) : json(list);
        if (path.includes('/pm/projects')) return typeof projects === 'number' ? json({ error: { code: 'FORBIDDEN', message: 'no' } }, projects) : json(projects);
        if (path.includes('/pm/members')) return json([{ id: 'user-2', name: 'Мария', email: 'm@example.com' }]);
        return json({}, 404);
    }) as unknown as typeof fetch;
}

const requested = (part: string) => (global.fetch as jest.Mock).mock.calls.map(([url]) => String(url)).filter((url) => url.includes(part));
const open = () => fireEvent.click(screen.getByTestId('assistant-launcher'));

/** The assistant, opened and asked, with its answer on screen. */
async function ask() {
    const view = render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <KeyboardShortcutProvider>
                <AssistantOpenProvider>
                    <TenantProvider value={TENANT}>
                        <AssistantPageContextProvider>
                            <AssistantLauncher />
                        </AssistantPageContextProvider>
                    </TenantProvider>
                </AssistantOpenProvider>
            </KeyboardShortcutProvider>
        </SWRConfig>,
    );
    open();
    const box = await screen.findByTestId<HTMLTextAreaElement>('assistant-input');
    fireEvent.change(box, { target: { value: 'q' } });
    fireEvent.submit(box.closest('form')!);
    await screen.findByTestId('assistant-answer');
    await waitFor(() => expect(box).toBeEnabled());
    return view;
}
const item = (n: number) => ({ kind: 'work-item', id: id(n), ref: `ENG-${n}` });
const page = (n: number) => ({ kind: 'page', id: id(n), ref: id(n) });
const PORTAL = { kind: 'project', id: id(90), ref: 'POR' };
const lists = async () => screen.findAllByTestId('pm-answer-records');
const said = () => screen.getByTestId('assistant-answer').querySelector('p')!;

beforeEach(() => {
    mockLocale = 'en';
});

describe.each(['en', 'bg'] as const)('in %s', (language) => {
    beforeEach(() => {
        mockLocale = language;
    });

    it('draws each item as the reader may see it, in the answer\'s order, and says no more of one than of another they may not', async () => {
        answer('ENG-2, ENG-1, ENG-3 and ENG-4.', [{ module: 'PM', items: [item(2), item(1), item(3), item(4)] }], {
            refs: [readable(1, { title: LONG, assigneeId: 'user-2', dueDate: '2026-12-31' }), readable(2), { id: id(3), access: 'none' }],
        });
        const { baseElement } = await ask();
        const [items] = await lists();
        await waitFor(() => expect(within(items!).getByText('Мария')).toBeInTheDocument());

        const refs = words().modules.pm.pages.editor.refs;
        expect(items).toHaveAccessibleName(words().modules.pm.assistant.records.items);
        const rows = within(items!).getAllByRole('listitem');
        expect(rows.map((r) => r.textContent!.slice(0, 5))).toEqual(['ENG-2', 'ENG-1', 'ENG-3', 'ENG-4']);
        expect(rows[0]).toHaveTextContent('Item 2');
        expect(rows[0]).toHaveTextContent('In review');
        expect(rows[0]).toHaveTextContent(refs.unassigned);
        expect(rows[1]).toHaveTextContent(LONG);
        expect(rows[1]!.textContent).toMatch(/2026/);
        // One that is gone and one that is hidden: word for word the same, and neither is a link.
        expect(rows[2]!.innerHTML.replace('ENG-3', 'ENG-4')).toBe(rows[3]!.innerHTML);
        expect(rows[2]).toHaveTextContent(`ENG-3 ${refs.noAccess}`);
        expect(within(rows[2]!).queryByRole('link')).toBeNull();
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it('names a project from the module\'s own list, and offers the list that was read', async () => {
        answer('Portal is late.', [{ module: 'PM', items: [PORTAL, { ...PORTAL, id: id(91), ref: 'OLD' }], list: `/pm/work-items?due=overdue&projectId=${id(90)}` }], {
            projects: [{ id: id(90), name: 'Клиентски портал', keyPrefix: 'POR' }],
        });
        const { baseElement } = await ask();
        const link = await screen.findByRole('link', { name: 'Клиентски портал' });
        expect(link).toHaveAttribute('href', '/t/acme/pm/projects/POR');
        const [projects] = await lists();
        expect(projects).toHaveAccessibleName(words().modules.pm.assistant.records.projects);
        expect(projects).toHaveTextContent(`OLD ${words().modules.pm.pages.editor.refs.noAccess}`);
        expect(requested('/pm/work-items/refs')).toEqual([]);

        // Loaded as a page, so a person who stands on that list sees it change.
        const list = screen.getByRole('link', { name: words().assistant.openList });
        expect(list).toHaveAttribute('href', `/t/acme/pm/work-items?due=overdue&projectId=${id(90)}`);
        expect(list).not.toHaveAttribute('data-prefetch');
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it('names a written page as the reader may see it, and shows no id of one they may not (6.4e)', async () => {
        answer('It ships in May.', [{ module: 'PM', items: [page(70), page(71)] }], { pages: [{ id: id(70), access: 'read', title: LONG, projectId: null }] });
        const { baseElement } = await ask();
        const link = await screen.findByRole('link', { name: LONG });
        expect(link).toHaveAttribute('href', `/t/acme/pm/pages/${id(70)}`);
        const [pages] = await lists();
        expect(pages).toHaveAccessibleName(words().modules.pm.assistant.records.pages);
        const rows = within(pages!).getAllByRole('listitem');
        expect(rows[1]).toHaveTextContent(new RegExp(`^${words().modules.pm.pages.editor.refs.noAccess}$`));
        expect(baseElement.textContent).not.toContain(id(71));
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it('shows the list that was asked for: what it holds, its filters, what was left out, and two ways on (7.3)', async () => {
        const path = `/pm/work-items?assigneeId=${id(2)}&due=next7d&cycleId=none&q=login`;
        const shown = { path, leftOut: ['създадени преди май', LONG], notes: ['WEEK', 'NOT_YET_INVENTED'] };
        answer('Two are due.', [{ module: 'PM', items: [], list: path, shown }], {
            list: {
                filters: [{ key: 'labelId', values: [{ value: id(9), gone: true }, { value: id(8), name: LONG }] }, { key: 'assigneeId', values: [{ value: id(2), name: 'Мария', email: 'm@example.com' }] }, { key: 'cycleId', values: [{ value: 'none' }] }, { key: 'due', values: [{ value: 'next7d' }] }],
                q: 'login', sort: null, lanes: null, layout: null, count: 2, maySave: true,
            },
        });
        const { baseElement } = await ask();
        const w = words().modules.pm.assistant.list;
        const card = await screen.findByRole('region', { name: w.label });
        const sentence = await within(card).findByText(
            { en: `Labelled not available or ${LONG}, assigned to Мария, in no cycle, due in the next 7 days, with the words “login”.`, bg: `С етикет недостъпно или ${LONG}, с изпълнител Мария, извън цикъл, със срок до 7 дни, с думите „login“.` }[language],
        );
        expect(requested('/pm/work-items/shown-list')).toEqual([expect.stringContaining(`?address=${encodeURIComponent(path)}`)]);

        const f = words().modules.pm.workItems.filters;
        const chips = within(within(card).getByRole('list', { name: w.filters })).getAllByRole('listitem');
        expect(chips.map((c) => [...c.querySelectorAll('div > span')].map((s) => s.textContent))).toEqual([[f.label, `${w.gone} ${language === 'en' ? 'or' : 'или'} ${LONG}`], [f.assignee, 'Мария'], [f.cycle, f.noCycle], [f.due, f.next7d], [w.search, 'login']]);
        // As wide as the card at most, on a phone too: a word without a break is broken, not cut and not scrolled to.
        for (const text of [sentence, ...card.querySelectorAll('li > div > span:last-child')]) expect(text).toHaveClass('wrap-anywhere');
        for (const chip of chips) expect(chip).toHaveClass('min-w-0', 'max-w-full');

        const left = within(card).getByTestId('pm-answer-list-left-out');
        expect(left).toHaveTextContent(w.leftOut);
        expect(within(left).getAllByRole('listitem').map((li) => li.textContent)).toEqual(shown.leftOut);
        expect(card).toHaveTextContent(w.notes.WEEK);
        expect(card.textContent).not.toMatch(/NOT_YET_INVENTED|modules\./);
        expect(card).toHaveTextContent(language === 'en' ? '2 work items now' : '2 работни елемента в момента');

        // The real list, and the same with its own "Save view" open: nothing is saved from here. The plain link is not said twice.
        expect(within(card).getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')])).toEqual([[w.open, `/t/acme${path}`], [w.save, `/t/acme${path}&save=view`]]);
        expect(screen.getAllByRole('link', { name: words().assistant.openList })).toHaveLength(1);
        expect(screen.queryByTestId('assistant-links')).toBeNull();
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it('says what was left out, and leads to the list, before its filters are read and where they cannot be (7.3)', async () => {
        const path = '/pm/work-items?due=overdue';
        let read!: () => void;
        answer('One is late.', [{ module: 'PM', items: [], list: path, shown: { path, leftOut: ['without a comment'], notes: [] } }], { list: 403, until: new Promise<void>((resolve) => (read = resolve)) });
        const { baseElement } = await ask();
        const w = words().modules.pm.assistant.list;
        const card = await screen.findByRole('region', { name: w.label });
        const stands = () => {
            expect(card).toHaveTextContent('without a comment');
            expect(within(card).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([`/t/acme${path}`]);
        };
        expect(card).toHaveTextContent(w.loading);
        stands();
        await act(async () => read());
        await waitFor(() => expect(card).toHaveTextContent(w.failed));
        stands();
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it('offers to save a list only to who may, and names every work item where nothing is filtered (7.3)', async () => {
        const path = '/pm/work-items?layout=board&lanes=assignee';
        answer('Here.', [{ module: 'PM', items: [], list: path, shown: { path, leftOut: [], notes: [] } }], { list: { filters: [], q: null, sort: null, lanes: { by: 'assignee' }, layout: 'board', count: 0, maySave: false } });
        await ask();
        const w = words().modules.pm.assistant.list;
        const card = await screen.findByRole('region', { name: w.label });
        await within(card).findByText(language === 'en' ? 'All work items, as a board by assignee.' : 'Всички работни елементи, като табло по изпълнител.');
        expect(card).toHaveTextContent(language === 'en' ? '0 work items now' : '0 работни елемента в момента');
        expect(within(card).queryByRole('list')).toBeNull();
        expect(within(card).getAllByRole('link')).toHaveLength(1);
        expect(within(card).queryByTestId('pm-answer-list-left-out')).toBeNull();
    });

    it('links where the figures of the answer are, in its own words, and nothing it has none for (6.4e)', async () => {
        const views = [
            { key: 'analytics', path: '/pm/analytics' },
            { key: 'cycle', path: `/pm/cycles/${id(60)}` },
            { key: 'not-yet-invented', path: '/pm/x' },
        ];
        answer('Twelve were done, see /pm/analytics.', [{ module: 'PM', items: [], views }]);
        const { baseElement } = await ask();
        const w = words().modules.pm.assistant.views;
        const links = within(screen.getByTestId('assistant-links')).getAllByRole('link');
        // The answer names Analytics by its address too, and it is linked once.
        expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
            [w.analytics, '/t/acme/pm/analytics'],
            [w.cycle, `/t/acme/pm/cycles/${id(60)}`],
        ]);
        expect(screen.queryByTestId('pm-answer-records')).toBeNull();
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it('says that it is reading, until it knows', async () => {
        let arrive: () => void = () => undefined;
        answer('ENG-1 of Portal.', [{ module: 'PM', items: [item(1), PORTAL, page(70)] }], { refs: [readable(1)], projects: 403, until: new Promise((done) => (arrive = done)) });
        await ask();
        const refs = words().modules.pm.pages.editor.refs;
        const [items, projects, pages] = await lists();
        expect(pages).toHaveTextContent(refs.loading);
        expect(items).toHaveTextContent(`ENG-1 ${refs.loading}`);
        expect(projects).toHaveTextContent(`POR ${refs.loading}`);
        await act(async () => arrive());
        await waitFor(() => expect(items).toHaveTextContent('Item 1'));
        // The read itself refused: the same words again.
        await waitFor(() => expect(projects).toHaveTextContent(`POR ${refs.noAccess}`));
    });
});

describe('the answer\'s own text', () => {
    it('links the keys the server vouched for, and no other word', async () => {
        const text = 'ENG-1 blocks ENG-12 and ENG-99.\n<b>ENG-1</b> /pm/work-items/ENG-77';
        answer(text, [{ module: 'PM', items: [item(1), item(12)] }], { refs: [readable(1), readable(12)] });
        await ask();
        await lists();
        expect(said().textContent).toBe(text);
        expect(within(said()).getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
            ['ENG-1', '/t/acme/pm/work-items/ENG-1'],
            ['ENG-12', '/t/acme/pm/work-items/ENG-12'],
            ['ENG-1', '/t/acme/pm/work-items/ENG-1'],
        ]);
        // A list of links is no reason to fetch every page behind them.
        for (const a of within(said()).getAllByRole('link')) expect(a).toHaveAttribute('data-prefetch', 'false');
    });

    it('has beside it what it says and did not read, as text, and nothing where all of it was read (gate H7)', async () => {
        answer('ENG-1 is due on 9 March and blocks ENG-99.', [{ module: 'PM', items: [item(1)] }], { refs: [readable(1)], notRead: ['9 March', 'ENG-99'] });
        await ask();
        await lists();
        const note = screen.getByTestId('assistant-not-read');
        expect(note).toHaveTextContent('Not in what the assistant read, so worked out by it or mistaken: 9 March · ENG-99. Check before you rely on it.');
        expect(within(note).queryByRole('link')).toBeNull();
        cleanup();

        answer('ENG-1 is late.', [{ module: 'PM', items: [item(1)] }], { refs: [readable(1)] });
        await ask();
        await lists();
        expect(screen.queryByTestId('assistant-not-read')).toBeNull();
    });

    it('links nothing, draws nothing and reads nothing when no records came', async () => {
        answer('ENG-1 is late.', []);
        await ask();
        expect(within(screen.getByTestId('assistant-answer')).queryByRole('link')).toBeNull();
        expect(screen.queryByTestId('pm-answer-records')).toBeNull();
        expect(requested('/pm/')).toEqual([]);
    });

    it('is still there when a newer server names what this build does not know', async () => {
        answer('ENG-1 and HR-2.', [
            { module: 'PM', items: [{ kind: 'dream', id: id(5), ref: 'ENG-1' }] },
            { module: 'HR' as never, items: [{ kind: 'person', id: id(6), ref: 'HR-2' }] },
        ]);
        await ask();
        expect(said()).toHaveTextContent('ENG-1 and HR-2.');
        expect(within(said()).queryByRole('link')).toBeNull();
    });
});

describe('a link that is followed', () => {
    it('closes the sheet that lies over the page, and keeps the conversation', async () => {
        answer('See ENG-1.', [{ module: 'PM', items: [item(1)] }], { refs: [readable(1)] });
        await ask();
        const card = await screen.findByRole('link', { name: /Item 1/ });

        // In another tab, the person stays where they are.
        for (const key of ['ctrlKey', 'metaKey', 'shiftKey'] as const) fireEvent.click(card, { [key]: true });
        expect(screen.getByTestId('assistant-launcher')).toHaveAttribute('aria-expanded', 'true');

        fireEvent.click(card);
        expect(screen.getByTestId('assistant-launcher')).toHaveAttribute('aria-expanded', 'false');
        open();
        expect(await screen.findByTestId('assistant-answer')).toHaveTextContent('See ENG-1.');

        fireEvent.click(within(said()).getByRole('link', { name: 'ENG-1' }));
        expect(screen.getByTestId('assistant-launcher')).toHaveAttribute('aria-expanded', 'false');
    });
});
