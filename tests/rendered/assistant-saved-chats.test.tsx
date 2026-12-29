/**
 * Saved chats in the assistant's window: it says that it saves, sends each
 * question with the chat it is in, says when one was not saved, and shows a
 * saved chat as it was, to go on from.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { SWRConfig } from 'swr';

import messages from '../../messages/en.json';

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => 'en'));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useSearchParams: () => new URLSearchParams(),
    useSelectedLayoutSegments: () => [],
    usePathname: () => '/t/acme/controls',
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
}));

import { TooltipProvider } from '@/components/ui/tooltip';
import { AssistantSheet } from '@/components/assistant/AssistantSheet';
import { AssistantOpenProvider, useAssistantOpen } from '@/components/assistant/assistant-open-context';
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

let sent: { url: string; body: Record<string, unknown> | null }[];
let streams: object[][];
let started: object;
let chat: { status: number; body: unknown };
let run: { status: number; body: unknown };

const json = (status: number, body: unknown) => ({
    ok: status < 400,
    status,
    headers: new Map([['content-type', 'application/json']]),
    json: async () => body,
    text: async () => JSON.stringify(body),
    body: null,
});
function sse(events: object[]) {
    const chunks = events.map((e) => new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`));
    return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (chunks.length > 0 ? { done: false, value: chunks.shift() } : { done: true }) }) } };
}

beforeEach(() => {
    sent = [];
    streams = [];
    started = { runId: 'run-1' };
    run = { status: 200, body: { runId: 'run-1', status: 'COMPLETED', answer: 'Two backups are late.', model: 'm', costTokens: 1, catalogueWasEmpty: false, toolCalls: [] } };
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string, init?: { body?: string }) => {
        sent.push({ url, body: init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null });
        if (url.endsWith('/assistant/stream')) return sse(streams.shift() ?? []);
        if (url.includes('/assistant/chats/')) return json(chat.status, chat.body);
        if (url.includes('/agents/questions/')) return json(run.status, run.body);
        if (url.endsWith('/agents/questions')) return json(202, started);
        return json(200, { agents: [], truncated: false });
    });
});

function Bringer() {
    const { openChat, setOpen } = useAssistantOpen();
    return (
        <>
            <input data-testid="bring" onChange={(e) => openChat(e.target.value)} />
            <button data-testid="leave" onClick={() => setOpen(false)} />
        </>
    );
}
const openChat = (id: string) => fireEvent.change(screen.getByTestId('bring'), { target: { value: id } });
const tree = (shown = true) => (
    <NextIntlClientProvider locale="en" messages={messages}>
        <SWRConfig value={{ provider: () => new Map() }}>
            <KeyboardShortcutProvider>
                <TooltipProvider>
                    <TenantProvider value={TENANT}>
                        <AssistantOpenProvider>
                            <Bringer />
                            <AssistantSheet agents open={shown} onClose={jest.fn()} onCloseAutoFocus={jest.fn()} titleId="t" />
                        </AssistantOpenProvider>
                    </TenantProvider>
                </TooltipProvider>
            </KeyboardShortcutProvider>
        </SWRConfig>
    </NextIntlClientProvider>
);
const open = () => render(tree());
async function put(question: string): Promise<void> {
    fireEvent.change(screen.getByTestId('assistant-input'), { target: { value: question } });
    await act(async () => void fireEvent.submit(screen.getByTestId('assistant-input').closest('form') as HTMLFormElement));
}
const asked = () => sent.filter((s) => s.url.endsWith('/assistant/stream')).map((s) => s.body);
const answer = (text: string, chatId: string | null) => [{ type: 'answer', text, seal: `seal of ${text}` }, { type: 'saved', chatId, keepDays: 90 }, { type: 'done', truncatedAny: false }];

it('says that it saves, and keeps each question in one chat until a new conversation', async () => {
    open();
    expect(screen.queryByTestId('assistant-saves')).toBeNull();
    streams = [answer('Two.', 'chat-1'), answer('Ana.', 'chat-1'), answer('None.', 'chat-2')];
    await put('How many?');
    expect(await screen.findByTestId('assistant-saves')).toHaveTextContent('saved for 90 days');
    await put('Whose?');
    fireEvent.click(await screen.findByRole('button', { name: 'New conversation' }));
    await put('Another?');
    expect(asked().map((b) => b?.chat)).toEqual([{ id: null }, { id: 'chat-1' }, { id: null }]);
    expect(screen.queryByTestId('assistant-not-saved')).toBeNull();
});

it('says nothing of saving where nothing is saved', async () => {
    open();
    streams = [[{ type: 'answer', text: 'Two.' }, { type: 'done', truncatedAny: false }]];
    await put('How many?');
    expect(await screen.findByText('Two.')).toBeInTheDocument();
    expect(screen.queryByTestId('assistant-saves')).toBeNull();
    expect(screen.queryByTestId('assistant-not-saved')).toBeNull();
});

it('an answer that was not saved says so, and the next question tries the same chat again', async () => {
    open();
    streams = [answer('Two.', 'chat-1'), answer('Ana.', null), answer('Yes.', 'chat-1')];
    await put('How many?');
    await put('Whose?');
    expect(await screen.findByTestId('assistant-not-saved')).toHaveTextContent('not saved');
    await put('Sure?');
    expect(asked().map((b) => b?.chat)).toEqual([{ id: null }, { id: 'chat-1' }, { id: 'chat-1', hasUnsaved: true }]);
});

const SAVED = {
    id: 'chat-9',
    lastTurnAt: '2026-12-20T10:00:00.000Z',
    earlier: 3,
    turns: [
        {
            question: 'Which controls failed?',
            events: [
                { type: 'tool_result', name: 'list_controls', ok: true, truncated: true },
                { type: 'answer', text: 'CTL-7 did.', seal: 'new seal' },
                { type: 'attachments', attachments: [], leftOut: 1 },
                { type: 'done', truncatedAny: false },
            ],
            agent: null,
        },
        { question: 'What is late?', events: [], agent: { id: 'a1', name: null, runId: 'run-1' } },
    ],
};

it('shows a saved chat as it was, says from when, reads an agent\'s answer from its run, and goes on from it', async () => {
    chat = { status: 200, body: SAVED };
    open();
    openChat('chat-9');
    expect(await screen.findByText('CTL-7 did.')).toBeInTheDocument();
    expect(screen.getByTestId('assistant-opened-chat')).toHaveTextContent(/A saved chat from .*2026.*3 earlier questions are not shown/);
    expect(screen.getByTestId('assistant-truncated')).toBeInTheDocument();
    expect(screen.getByText('1 chart or file was too large to keep with the chat.')).toBeInTheDocument();
    expect(await screen.findByText('Two backups are late.')).toBeInTheDocument();
    expect(screen.getByText('To an agent that is no longer here')).toBeInTheDocument();

    streams = [answer('Ana.', 'chat-9')];
    await put('Who owns it?');
    // The assistant's own turn goes along with its new seal; the agent's never does.
    expect(asked()[0]).toMatchObject({ chat: { id: 'chat-9' }, history: [{ question: 'Which controls failed?', answer: 'CTL-7 did.', answerSeal: 'new seal' }] });
});

it('an agent\'s answer that is no longer there is said to be gone', async () => {
    chat = { status: 200, body: SAVED };
    run = { status: 403, body: { error: { message: 'RUN_NOT_READABLE' } } };
    open();
    openChat('chat-9');
    expect(await screen.findByTestId('assistant-agent-end')).toHaveTextContent('can no longer be read here');
});

it('a chat that cannot be opened says so and leaves the window usable', async () => {
    chat = { status: 404, body: {} };
    open();
    openChat('gone');
    expect(await screen.findByText(/could not be opened/)).toBeInTheDocument();
    streams = [answer('Two.', 'chat-1')];
    await put('How many?');
    expect(asked()[0]?.chat).toEqual({ id: null });
});

it('takes no question while a saved chat is on its way, which would replace it', async () => {
    chat = { status: 200, body: SAVED };
    open();
    openChat('chat-9');
    expect(screen.getByTestId('assistant-input')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(await screen.findByText('CTL-7 did.')).toBeInTheDocument();
    expect(screen.getByTestId('assistant-input')).toBeEnabled();
});

it('closed before a saved chat has arrived, the window is ready for a question again', async () => {
    chat = { status: 200, body: SAVED };
    open();
    openChat('chat-9');
    expect(screen.getByTestId('assistant-input')).toBeDisabled();
    await act(async () => void fireEvent.click(screen.getByTestId('leave')));
    expect(screen.getByTestId('assistant-input')).toBeEnabled();
    expect(screen.queryByText('CTL-7 did.')).toBeNull();
    expect(screen.queryByTestId('assistant-opened-chat')).toBeNull();
});

it('stops saying that it saves once an answer is not saved, because saving was turned off', async () => {
    open();
    streams = [answer('Two.', 'chat-1'), [{ type: 'answer', text: 'Ana.' }, { type: 'done', truncatedAny: false }]];
    await put('How many?');
    expect(await screen.findByTestId('assistant-saves')).toBeInTheDocument();
    await put('Whose?');
    expect(await screen.findByText('Ana.')).toBeInTheDocument();
    expect(screen.queryByTestId('assistant-saves')).toBeNull();
});

it('an agent\'s answer that did not arrive is asked for again, and never called gone', async () => {
    jest.useFakeTimers();
    try {
        chat = { status: 200, body: SAVED };
        const there = run;
        run = { status: 429, body: {} };
        open();
        openChat('chat-9');
        await act(async () => void (await jest.advanceTimersByTimeAsync(100)));
        expect(screen.queryByTestId('assistant-agent-end')).toBeNull();
        run = there;
        await act(async () => void (await jest.advanceTimersByTimeAsync(5_100)));
        expect(screen.getByText('Two backups are late.')).toBeInTheDocument();

        run = { status: 503, body: {} };
        openChat('chat-8');
        await act(async () => void (await jest.advanceTimersByTimeAsync(20_000)));
        expect(screen.getByTestId('assistant-agent-end')).toHaveTextContent('could not be read just now');
    } finally {
        jest.useRealTimers();
    }
});

describe('what it remembers of what I said', () => {
    const remembered = [{ type: 'remembered', id: 'm1', text: 'I look after ISO 27001' }, { type: 'answer', text: 'Two.' }, { type: 'done', truncatedAny: false }];

    it('is shown under my question in my own words, and Undo deletes it', async () => {
        open();
        streams = [remembered];
        await put('I look after ISO 27001. What is late?');
        expect(asked()[0]).toMatchObject({ showsRemembered: true });
        const note = await screen.findByTestId('assistant-remembered');
        expect(note).toHaveTextContent('Remembered: “I look after ISO 27001”');
        await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })));
        expect(global.fetch).toHaveBeenCalledWith('/api/t/acme/assistant/memories/m1', { method: 'DELETE' });
        expect(note).toHaveTextContent('No longer remembered.');
        expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    it('and is not said to be remembered again when the window is opened later', async () => {
        const { rerender } = open();
        streams = [remembered];
        await put('I look after ISO 27001. What is late?');
        await act(async () => void fireEvent.click(await screen.findByRole('button', { name: 'Undo' })));
        rerender(tree(false));
        await waitFor(() => expect(screen.queryByTestId('assistant-remembered')).toBeNull());
        rerender(tree(true));
        expect(await screen.findByTestId('assistant-remembered')).toHaveTextContent('No longer remembered.');
        expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    it('says when it could not be undone, and lets me try again', async () => {
        open();
        streams = [remembered];
        await put('I look after ISO 27001. What is late?');
        await screen.findByTestId('assistant-remembered');
        (global.fetch as jest.Mock).mockRejectedValueOnce(new Error('offline'));
        await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })));
        expect(screen.getByTestId('assistant-remembered')).toHaveTextContent('It could not be undone.');
        expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled();
    });
});
