/**
 * The assistant's window can put the question to an agent of the register.
 *
 * Driven through the real window with a stubbed `fetch`: whom it offers, what
 * it sends, that it waits for the run, and what it never does, which is to send
 * an agent's answer to the assistant as the person's own words.
 */
import React from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { SWRConfig } from 'swr';

import messages from '../../messages/en.json';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useSearchParams: () => new URLSearchParams(),
    useSelectedLayoutSegments: () => [],
    usePathname: () => '/t/acme/controls',
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
}));

import { TooltipProvider } from '@/components/ui/tooltip';
import { AssistantSheet } from '@/components/assistant/AssistantSheet';
import { AssistantOpenProvider } from '@/components/assistant/assistant-open-context';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { getPermissionsForRole } from '@/lib/permissions';
import { TenantProvider, type TenantContextValue } from '@/lib/tenant-context-provider';

const TENANT: TenantContextValue = {
    userId: 'user-1',
    tenantId: 'tenant-1',
    tenantSlug: 'acme',
    tenantName: 'Acme',
    role: 'EDITOR' as TenantContextValue['role'],
    permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: true },
    appPermissions: getPermissionsForRole('EDITOR'),
    modules: { processCanvas: true },
    assistant: { compliance: true, modules: [], proposes: true },
};

interface Sent {
    url: string;
    body: Record<string, unknown> | null;
}
let sent: Sent[];
let runs: Array<Record<string, unknown>>;
let ask: { status: number; body: unknown } | null;
let truncated: boolean;

const run = (over: Record<string, unknown>) => ({
    runId: 'run-1',
    status: 'COMPLETED',
    answer: null,
    model: 'm',
    costTokens: 1,
    catalogueWasEmpty: false,
    toolCalls: [],
    ...over,
});
const reply = (status: number, body: unknown) => ({
    ok: status < 400,
    status,
    headers: new Map([['content-type', 'application/json']]),
    json: async () => body,
    text: async () => JSON.stringify(body),
    body: null,
});

beforeEach(() => {
    jest.useFakeTimers();
    sent = [];
    runs = [];
    truncated = false;
    ask = { status: 202, body: { runId: 'run-1' } };
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string, init?: { body?: string }) => {
        sent.push({ url, body: init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null });
        if (url.endsWith('/assistant/agents')) return reply(200, { agents: [{ id: 'a1', name: 'Backup Reader' }], truncated });
        if (url.endsWith('/agents/questions')) {
            if (!ask) throw new TypeError('Failed to fetch');
            return reply(ask.status, ask.body);
        }
        if (url.endsWith('/agents/questions/run-1')) return reply(200, runs.length > 1 ? runs.shift() : runs[0]);
        return reply(503, { error: { message: 'no stream here' } });
    });
});
afterEach(() => jest.useRealTimers());

function open(agents = true, tenant = TENANT) {
    const tree = (isOpen: boolean) => (
        <NextIntlClientProvider locale="en" messages={messages}>
            <SWRConfig value={{ provider: () => new Map() }}>
                <KeyboardShortcutProvider>
                    <TooltipProvider>
                        <TenantProvider value={tenant}>
                            <AssistantOpenProvider>
                                <AssistantSheet agents={agents} open={isOpen} onClose={onClose} onCloseAutoFocus={jest.fn()} titleId="t" />
                            </AssistantOpenProvider>
                        </TenantProvider>
                    </TooltipProvider>
                </KeyboardShortcutProvider>
            </SWRConfig>
        </NextIntlClientProvider>
    );
    const onClose = jest.fn();
    const view = render(tree(true));
    return { onClose, show: (isOpen: boolean) => view.rerender(tree(isOpen)) };
}

const picker = () => within(screen.getByTestId('assistant-agent-picker')).getByRole('combobox');
const tick = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));

async function choose(name: string): Promise<void> {
    await waitFor(() => expect(picker()).toBeInTheDocument());
    fireEvent.click(picker());
    fireEvent.click(await screen.findByRole('option', { name }));
}
function type(question: string): void {
    fireEvent.change(screen.getByTestId('assistant-input'), { target: { value: question } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
}
const posts = () => sent.filter((s) => s.body !== null);

it('asks the chosen agent, waits for its run, and shows what it read', async () => {
    open();
    await choose('Backup Reader');
    expect(screen.getByPlaceholderText('Ask Backup Reader')).toBeInTheDocument();
    runs = [
        run({ status: 'RUNNING' }),
        run({
            answer: '## Backups\n**Two** controls cover backups.',
            toolCalls: [{ seq: 1, tool: 'list_controls', outcome: 'DONE', refusal: null, guardVerdict: 'CLEAN' }],
        }),
    ];
    type('Which controls do we have for backups?');
    await tick(0);
    expect(posts()).toEqual([
        { url: '/api/t/acme/agents/questions', body: { question: 'Which controls do we have for backups?', agentId: 'a1', chat: { id: null } } },
    ]);
    expect(screen.getByTestId('assistant-phase')).toHaveTextContent('Backup Reader is working on it');
    await tick(1_600);
    expect(screen.queryByTestId('assistant-answer')).toBeNull();
    await tick(1_600);
    expect(screen.getByTestId('assistant-answer')).toHaveTextContent('Two controls cover backups.');
    expect(screen.getByTestId('assistant-answer').textContent).not.toMatch(/[*#]/);
    expect(screen.getByTestId('assistant-calls')).toBeInTheDocument();
    expect(screen.getByTestId('assistant-question')).toHaveTextContent('To Backup Reader');
});

it('never sends an agent’s answer to the assistant', async () => {
    open();
    await choose('Backup Reader');
    runs = [run({ answer: 'Two controls cover backups.' })];
    type('Which controls?');
    await tick(1_600);
    await choose('Assistant');
    type('And who owns them?');
    await tick(0);
    const last = posts().at(-1)!;
    expect(last.url).toBe('/api/t/acme/assistant/stream');
    expect(last.body).not.toHaveProperty('history');
    expect(JSON.stringify(last.body)).not.toContain('Two controls');
});

it('says a refusal in words, and what an agent without tools means', async () => {
    open();
    await choose('Backup Reader');
    ask = { status: 403, body: { error: { code: 'FORBIDDEN', message: 'AGENT_KILL_SWITCHED: A kill switch is in force (scope: AGENT).' } } };
    type('Hello?');
    await tick(0);
    expect(screen.getByTestId('assistant-error')).toHaveTextContent('stopped with its kill switch');
    expect(screen.getByTestId('assistant-error')).not.toHaveTextContent('scope');

    ask = { status: 202, body: { runId: 'run-1' } };
    runs = [run({ status: 'EMPTY_CATALOGUE', catalogueWasEmpty: true, answer: 'All is well.' })];
    type('Hello?');
    await tick(1_600);
    expect(screen.getByTestId('assistant-agent-end')).toHaveTextContent('no tools for reading records');
    expect(screen.queryByText('All is well.')).toBeNull();
});

it('never shows a run that did not finish as an answer', async () => {
    open();
    await choose('Backup Reader');
    runs = [run({ status: 'FAILED', answer: 'Let me look at the controls first.' })];
    type('Hello?');
    await tick(1_600);
    expect(screen.getByTestId('assistant-agent-end')).toHaveTextContent('did not finish');
});

it('words a question that did not arrive, and a refusal without a sentence', async () => {
    open();
    await choose('Backup Reader');
    ask = null;
    type('Hello?');
    await tick(0);
    expect(screen.getByTestId('assistant-agent-end')).toHaveTextContent('did not reach the agent');
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();

    ask = { status: 502, body: null };
    type('Hello?');
    await tick(0);
    expect(screen.getByTestId('assistant-error')).toHaveTextContent(messages.agents.ask.refusedUnknown);
});

it('says that the list was cut', async () => {
    truncated = true;
    open();
    expect(await screen.findByText('The list shows the first 1 agents.')).toBeInTheDocument();
});

it('still waits for the agent after the window is closed', async () => {
    const { onClose, show } = open();
    await choose('Backup Reader');
    runs = [run({ status: 'RUNNING' }), run({ answer: 'Done meanwhile.' })];
    type('Hello?');
    await tick(0);
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(onClose).toHaveBeenCalled();
    show(false);
    await tick(3_300);
    show(true);
    expect(await screen.findByText('Done meanwhile.')).toBeInTheDocument();
});

it.each([
    ['the deployment takes no questions', false, TENANT],
    ['the person has the assistant for a module only', true, { ...TENANT, assistant: { compliance: false, modules: [], proposes: false } }],
] as const)('offers no choice and asks for none where %s', async (_name, agents, tenant) => {
    open(agents, tenant as TenantContextValue);
    await tick(50);
    expect(screen.queryByTestId('assistant-agent-picker')).toBeNull();
    expect(sent).toEqual([]);
});
