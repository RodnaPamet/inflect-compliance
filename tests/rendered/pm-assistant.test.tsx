/**
 * The assistant around the PM module, as a person sees it (Islestone module
 * 6.4a), in English and Bulgarian over the real catalogues: first questions
 * for the page and for the item open beside it, tools named in words, the
 * server's own sentences in the reader's language, the module's pages as
 * links, and the palette's row that brings a typed question over.
 *
 * As in `assistant-sheet.test.tsx`, `fetch` answers with a real stream and the
 * real hook reads it.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import React from 'react';
import { ReadableStream } from 'node:stream/web';

type Language = 'en' | 'bg';
let mockLocale: Language = 'en';
let mockPath = '/t/acme/pm/projects/ENG';

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next-auth/react', () => ({ signOut: jest.fn(), signIn: jest.fn() }));
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), forward: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() };
    return {
        useParams: () => ({ tenantSlug: 'acme' }),
        useSearchParams: () => new URLSearchParams(),
        useSelectedLayoutSegment: () => null,
        useSelectedLayoutSegments: () => [],
        usePathname: () => mockPath,
        useRouter: () => router,
    };
});
// The item's own screen has its own tests; here it only has to be open.
jest.mock('@/components/pm/work-items/WorkItemDetail', () => ({ WorkItemDetail: () => <p>the item</p> }));

import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

import type { AssistantStreamEvent } from '@/app-layer/ai/assistant/stream-events';
import { AssistantLauncher } from '@/components/assistant/AssistantLauncher';
import { AssistantOpenProvider } from '@/components/assistant/assistant-open-context';
import { AssistantPageContextProvider } from '@/components/assistant/assistant-page-context';
import { CommandPalette, CommandPaletteProvider, useCommandPalette } from '@/components/command-palette';
import { WorkItemSheet } from '@/components/pm/work-items/WorkItemSheet';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { MCP_MODULE_PERSON_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { TenantProvider, type TenantContextValue } from '@/lib/tenant-context-provider';

const WORDS = { en, bg };
const words = () => WORDS[mockLocale];
const ITEM = `c${'a'.repeat(24)}`;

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

let openPalette: () => void = () => undefined;
function PaletteHandle() {
    const { open } = useCommandPalette();
    React.useEffect(() => {
        openPalette = open;
    }, [open]);
    return null;
}

function mount(tenant: Partial<TenantContextValue> = {}, item: string | null = null) {
    const tree = (open: string | null) => (
        <KeyboardShortcutProvider>
            <AssistantOpenProvider>
                <CommandPaletteProvider>
                    <PaletteHandle />
                    <CommandPalette />
                    <TenantProvider value={{ ...TENANT, ...tenant }}>
                        <AssistantPageContextProvider>
                            <WorkItemSheet workItemId={open} onClose={() => undefined} onOpenItem={() => undefined} />
                            <AssistantLauncher />
                        </AssistantPageContextProvider>
                    </TenantProvider>
                </CommandPaletteProvider>
            </AssistantOpenProvider>
        </KeyboardShortcutProvider>
    );
    const view = render(tree(item));
    return { ...view, show: (open: string | null) => view.rerender(tree(open)) };
}

/** The assistant's stream answers with `events`; every search finds `hits`. */
function answer(events: AssistantStreamEvent[], hits: Array<{ id: string; title: string }> = []) {
    global.fetch = jest.fn(async (url: string) => {
        if (!String(url).endsWith('/assistant/stream')) {
            return { ok: true, status: 200, json: async () => ({ hits: hits.map((h) => ({ ...h, type: 'control', subtitle: null, badge: null, href: '/x' })), meta: {} }) };
        }
        const body = new ReadableStream({
            start(controller) {
                for (const e of events) controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`));
                controller.close();
            },
        });
        return { ok: true, status: 200, body };
    }) as unknown as typeof fetch;
}

const open = () => fireEvent.click(screen.getByTestId('assistant-launcher'));
const box = () => screen.getByTestId<HTMLTextAreaElement>('assistant-input');
const starters = () => within(screen.getByTestId('assistant-starters')).getAllByRole('button').map((b) => b.textContent);
async function ask(): Promise<Record<string, unknown>> {
    fireEvent.change(box(), { target: { value: 'q' } });
    fireEvent.submit(box().closest('form')!);
    await waitFor(() => expect(box()).toBeEnabled());
    const sent = (global.fetch as jest.Mock).mock.calls.filter(([url]) => String(url).endsWith('/assistant/stream')).at(-1)!;
    return (JSON.parse((sent[1] as { body: string }).body) as { pageContext: Record<string, unknown> }).pageContext;
}
/** The stream says `event` and goes on; what it returns ends it. */
function working(event: AssistantStreamEvent): () => void {
    let end: () => void = () => undefined;
    const body = new ReadableStream({
        start(controller) {
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
            end = () => controller.close();
        },
    });
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, body })) as unknown as typeof fetch;
    return () => end();
}
const done: AssistantStreamEvent = { type: 'done', truncatedAny: false };

beforeAll(async () => {
    answer([]);
    const { unmount } = mount();
    open();
    await screen.findByTestId('assistant-empty');
    unmount();
});

beforeEach(() => {
    mockLocale = 'en';
    mockPath = '/t/acme/pm/projects/ENG';
    answer([{ type: 'answer', text: 'ok' }, done]);
});

describe.each(['en', 'bg'] as const)('in %s', (language) => {
    beforeEach(() => {
        mockLocale = language;
    });

    it('offers questions about the page, and puts one in the box without sending it', async () => {
        const { baseElement } = mount();
        open();
        const s = words().modules.pm.assistant.starters;
        expect(starters()).toEqual([s.projectOverdue, s.projectUnassigned, s.projectMilestones]);
        expect(await axe(baseElement)).toHaveNoViolations();

        fireEvent.click(screen.getByRole('button', { name: s.projectOverdue }));
        expect(box().value).toBe(s.projectOverdue);
        expect(box()).toHaveFocus();
        // Another takes its place; what the person typed is kept.
        fireEvent.click(screen.getByRole('button', { name: s.projectMilestones }));
        expect(box().value).toBe(s.projectMilestones);
        fireEvent.change(box(), { target: { value: 'my own words' } });
        fireEvent.click(screen.getByRole('button', { name: s.projectOverdue }));
        expect(box().value).toBe(`my own words\n${s.projectOverdue}`);
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('words a turn: the tools, the proposal, the early stop and the pages, with no code and no English left over', async () => {
        const notice = 'I stopped after 24 data lookups for this question.';
        answer([
            { type: 'tool_call', name: 'pm_list_work_items' },
            { type: 'tool_result', name: 'pm_list_work_items', ok: true, truncated: false },
            { type: 'tool_result', name: 'list_risks', ok: false, truncated: false },
            { type: 'tool_result', name: 'crm_list_deals', ok: true, truncated: false },
            { type: 'halt', outcome: 'halted-tool-calls', notice, limit: 24 },
            { type: 'answer', text: `Two are late: /pm/work-items\n\n${notice}`, pages: ['/pm/work-items'] },
            done,
        ]);
        const { baseElement } = mount();
        open();
        await ask();

        const w = words();
        const calls = screen.getByTestId('assistant-calls').textContent;
        expect(calls).toContain(w.modules.pm.assistant.tools.pm_list_work_items);
        expect(calls).toContain(w.assistant.tools.list_risks);
        // Another module's tool in that module's words (#6958).
        expect(calls).toContain(w.modules.crm.assistant.tools.crm_list_deals);
        expect(screen.getByTestId('assistant-halt').textContent).toContain('24');
        expect(screen.getByTestId('assistant-answer').textContent).not.toContain(notice);
        expect(baseElement.textContent).not.toContain(notice);
        expect(within(screen.getByTestId('assistant-links')).getByRole('link')).toHaveAttribute('href', '/t/acme/pm/work-items');
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it('says that the agents are stopped, and a page one release older shows the sentence it was sent (6.6a)', async () => {
        const notice = 'AI agents are stopped in this workspace at the moment, and the assistant stops with them, so I did not finish this. An administrator can tell you more.';
        const stopped = (outcome: string) => [{ type: 'halt', outcome, notice, limit: 0 }, { type: 'answer', text: notice }, done] as AssistantStreamEvent[];
        answer(stopped('halted-agents-stopped'));
        const { baseElement } = mount();
        open();
        await ask();
        expect(screen.getByTestId('assistant-halt')).toHaveTextContent(words().assistant.halted.agentsStopped);
        // Once, in the reader's language, and not again as the answer.
        expect(baseElement.textContent!.split(words().assistant.halted.agentsStopped)).toHaveLength(2);
        if (language === 'bg') expect(baseElement.textContent).not.toContain(notice);
        expect(await axe(baseElement)).toHaveNoViolations();

        // What the older page does with an outcome it has no words for.
        answer(stopped('halted-not-yet-invented'));
        await ask();
        expect(screen.getAllByTestId('assistant-halt').at(-1)).toHaveTextContent(notice);
    });

    it('names the records the content guard flagged, and says so without a name where there is none (#6809)', async () => {
        const stopped = (notice: string, flagged?: readonly string[]) =>
            [{ type: 'halt', outcome: 'halted-guard-review', notice, ...(flagged && { flagged }) }, { type: 'answer', text: notice }, done] as AssistantStreamEvent[];
        answer(stopped('I stopped: something in WEB-3, WEB-12.', ['WEB-3', 'WEB-12']));
        const { baseElement } = mount();
        open();
        await ask();
        const said = words().assistant.halted;
        expect(screen.getByTestId('assistant-halt')).toHaveTextContent(said.guardReviewIn.replace('{records}', 'WEB-3, WEB-12'));
        expect(baseElement.textContent).not.toContain('I stopped');
        expect(await axe(baseElement)).toHaveNoViolations();

        answer(stopped('I stopped: something in what I read.'));
        await ask();
        expect(screen.getAllByTestId('assistant-halt').at(-1)).toHaveTextContent(said.guardReview);
    });

    it('offers one question about progress or the page where there is something to read, and says what it reads while it does (6.4e)', async () => {
        const w = words().modules.pm.assistant;
        for (const [path, first] of [
            ['/t/acme/pm/analytics', w.starters.analyticsPace],
            [`/t/acme/pm/pages/${ITEM}`, w.starters.pageSummary],
        ] as const) {
            mockPath = path;
            const { unmount } = mount();
            open();
            expect(starters()[0]).toBe(first);
            unmount();
        }
        mount();
        open();
        for (const name of MCP_MODULE_PERSON_TOOL_NAMES.PM) {
            const end = working({ type: 'tool_call', name });
            fireEvent.change(box(), { target: { value: 'q' } });
            fireEvent.submit(box().closest('form')!);
            await waitFor(() => expect(screen.getByTestId('assistant-phase')).toHaveTextContent(`${w.tools[name]}…`));
            await act(async () => end());
            await waitFor(() => expect(box()).toBeEnabled());
        }
    });

    it('words the outcome of a proposal and a refusal, and shows the text of a code it does not know', async () => {
        answer([
            {
                type: 'answer',
                text: 'ENGLISH',
                sentence: { code: 'PROPOSAL_QUEUED', values: { kind: 'MODULE', module: 'PM', action: 'work_item', title: 'Fix {login}' } },
                proposal: { id: 'p1', kind: 'MODULE', status: 'PENDING' },
            },
            done,
        ]);
        mount();
        open();
        await ask();
        const said = screen.getByTestId('assistant-answer').textContent;
        expect(said).toContain(words().agents.proposals.moduleAction.PM_work_item);
        expect(said).toContain('Fix {login}');
        expect(said).not.toContain('ENGLISH');

        answer([{ type: 'refusal', reason: 'ENGLISH', sentence: { code: 'DAILY_LIMIT', values: { limit: 50, minutes: 1 } } }, done]);
        await ask();
        const refusal = screen.getByTestId('assistant-refusal').textContent;
        expect(refusal).toContain(language === 'en' ? 'about 1 minute.' : 'около 1 минута.');
        expect(refusal).not.toContain('ENGLISH');

        answer([{ type: 'refusal', reason: 'NEWER', sentence: { code: 'NOT_YET_INVENTED' } } as never, done]);
        await ask();
        expect(screen.getAllByTestId('assistant-refusal').at(-1)!.textContent).toContain('NEWER');
    });

    it('offers what was typed in the palette as a question, last, once the searches have answered', async () => {
        answer([], [{ id: 'c1', title: 'Access control' }]);
        const { baseElement } = mount();
        act(() => openPalette());
        const typeIn = (value: string) => fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value } });
        const row = () => screen.queryByTestId('command-palette-ask-assistant');

        typeIn('late work');
        expect(row()).toBeNull();
        await waitFor(() => expect(row()).toBeInTheDocument());
        expect(row()).toHaveTextContent(words().commandPalette.askAssistantAbout.replace('{question}', 'late work'));
        // The record that was found comes first, and has the Enter.
        const rows = screen.getAllByRole('option');
        expect(rows.at(-1)).toBe(row());
        expect(row()).toHaveAttribute('aria-selected', 'false');
        expect(await axe(baseElement)).toHaveNoViolations();

        // With nothing else found it has the Enter itself, and the line that says so stays.
        answer([]);
        typeIn('what is late');
        expect(row()).toBeNull();
        await waitFor(() => expect(row()).toHaveAttribute('aria-selected', 'true'));
        expect(screen.getByText(words().commandPalette.noResults)).toBeInTheDocument();
        fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Enter' });

        await waitFor(() => expect(box().value).toBe('what is late'));
        await waitFor(() => expect(box()).toHaveFocus());
        expect((global.fetch as jest.Mock).mock.calls.some(([url]) => String(url).endsWith('/assistant/stream'))).toBe(false);
    });
});

describe('what it is told of the page', () => {
    it('the item open beside a list, until it closes', async () => {
        mockPath = '/t/acme/pm/work-items';
        const view = mount({}, ITEM);
        act(() => openPalette());
        fireEvent.change(screen.getByTestId('command-palette-input'), { target: { value: 'why' } });
        fireEvent.click(await screen.findByTestId('command-palette-ask-assistant'));
        await screen.findByTestId('assistant-starters');
        expect(starters()[0]).toBe(en.modules.pm.assistant.starters.itemBlocked);
        expect(await ask()).toEqual({ route: '/t/acme/pm/work-items', entity: 'work-item', selectedIds: [ITEM] });

        view.show(null);
        expect(await ask()).toEqual({ route: '/t/acme/pm/work-items' });
    });
});

describe('a person the module does not concern', () => {
    it.each([
        ['a workspace without it', { modules: { processCanvas: true } }],
        ['a person without a role in it', { appPermissions: getPermissionsForRole('ADMIN') }],
    ])('%s: the compliance questions', (_name, tenant) => {
        mockPath = '/t/acme/controls';
        mount(tenant);
        open();
        expect(starters()).toEqual(Object.values(en.assistant.starters));
        expect(screen.getByTestId('assistant-empty').textContent).not.toMatch(/project|work item/i);
    });

    it('only those they could be answered', () => {
        mockPath = '/t/acme/controls';
        const all = getPermissionsForRole('ADMIN');
        mount({ appPermissions: { ...all, risks: { ...all.risks, view: false } } });
        open();
        expect(starters()).not.toContain(en.assistant.starters.highestRisks);
        expect(starters()).toHaveLength(2);
    });
});
