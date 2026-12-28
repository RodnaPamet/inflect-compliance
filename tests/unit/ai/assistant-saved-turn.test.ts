/** What a saved turn keeps and brings back, and what it asks of whoever opens it. */
import {
    SAVED_ATTACHMENTS_MAX_CHARS,
    chatTitleOf,
    excerptAround,
    mayOpenChat,
    replayedEvents,
    savedTurnOf,
    toolsCalledIn,
} from '@/app-layer/ai/assistant/saved-turn';
import type { AssistantStreamEvent } from '@/app-layer/ai/assistant/stream-events';

const file = (cell: string) =>
    ({ type: 'file', title: 'T', source: 'list_risks', partial: false, filtered: false, columns: ['a'], rows: [[cell]] }) as const;
const read = (name: string): AssistantStreamEvent => ({ type: 'tool_result', name, ok: true, truncated: false });

it('keeps what the window drew the answer from, with the words apart and no seal', () => {
    const events: AssistantStreamEvent[] = [
        { type: 'thinking' },
        read('list_risks'),
        { type: 'halt', outcome: 'STEP_LIMIT' as never, notice: 'Stopped.', limit: 8 },
        { type: 'answer', text: 'Twelve.', seal: 'S1', pages: ['/crm'] },
        { type: 'attachments', attachments: [file('x')] },
    ];
    const turn = savedTurnOf(events);
    expect(turn?.answer).toBe('Twelve.');
    expect(turn?.replay).not.toContain('Twelve.');
    expect(turn?.replay).not.toContain('S1');
    expect(replayedEvents('Twelve.', 'S2', turn?.replay ?? null)).toEqual([
        events[1],
        events[2],
        { type: 'answer', text: 'Twelve.', seal: 'S2', pages: ['/crm'] },
        events[4],
        { type: 'done', truncatedAny: false },
    ]);
});

it('keeps no refused question, and no turn that brought nothing', () => {
    expect(savedTurnOf([{ type: 'thinking' }])).toBeNull();
    expect(savedTurnOf([{ type: 'answer', text: 'x' }, { type: 'refusal', reason: 'no' }])).toBeNull();
});

it('a file too large to keep is left out and counted; a smaller one beside it stays', () => {
    const turn = savedTurnOf([
        { type: 'answer', text: 'x' },
        { type: 'attachments', attachments: [file('y'.repeat(SAVED_ATTACHMENTS_MAX_CHARS)), file('small')] },
    ]);
    expect(replayedEvents('x', 's', turn?.replay ?? null)[1]).toEqual({ type: 'attachments', attachments: [file('small')], leftOut: 1 });
});

it.each([null, '', 'not json', '{}', '[null]'])('a replay of %j leaves the words', (replay) => {
    expect(replayedEvents('Words.', 's', replay)).toEqual([
        { type: 'answer', text: 'Words.', seal: 's' },
        { type: 'done', truncatedAny: false },
    ]);
});

it('names each tool that was called once', () => {
    expect(toolsCalledIn([read('list_controls'), { type: 'answer', text: 'x' }, read('list_controls'), read('crm_list_deals')])).toEqual(['list_controls', 'crm_list_deals']);
});

it('opens to somebody who holds all it was read under, and does not ask for proposing', () => {
    const access = { compliance: true, modules: ['PM'] as const, proposes: false };
    const cover = { compliance: true, keys: ['crm.view', 'controls.view'] };
    const holding = (...keys: string[]) => (key: string) => keys.includes(key);
    expect(mayOpenChat(access, holding('crm.view', 'controls.view'), cover)).toBe(true);
    expect(mayOpenChat(access, holding('controls.view'), cover)).toBe(false);
    expect(mayOpenChat({ ...access, compliance: false }, holding('crm.view', 'controls.view'), cover)).toBe(false);
    expect(mayOpenChat(null, () => true, { compliance: false, keys: [] })).toBe(false);
});

it('a chat is called by the start of its first question, cut at a word', () => {
    expect(chatTitleOf('  Which\n risks?  ')).toBe('Which risks?');
    const title = chatTitleOf('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen');
    expect(title).toBe('one two three four five six seven eight nine ten eleven twelve thirteen…');
    expect(chatTitleOf('ж'.repeat(200))).toBe(`${'ж'.repeat(80)}…`);
});

it('an excerpt holds the words found, in any case', () => {
    expect(excerptAround('Рискът е ВИСОК за доставчика', 'висок')).toBe('Рискът е ВИСОК за доставчика');
    expect(excerptAround(`${'a '.repeat(100)}needle${' b'.repeat(100)}`, 'NEEDLE')).toMatch(/^….*needle.*…$/);
    expect(excerptAround('nothing', 'needle')).toBeNull();
});
