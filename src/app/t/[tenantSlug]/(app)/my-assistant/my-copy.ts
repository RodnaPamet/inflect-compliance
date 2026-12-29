import type { AnswerAttachment } from '@/app-layer/ai/assistant/attachment-types';
import type { ExportedTurn } from '@/app-layer/usecases/assistant-chats';
import type { MyAssistant } from '@/app-layer/usecases/assistant-profile';

import type { MemoriesWire } from './memory-wire';

/** Whether the assistant has anything of this person's, whatever is allowed now. */
export const keepsSomething = (mine: MyAssistant): boolean => mine.instructions !== '' || mine.hasChats || mine.hasMemories;

/** A saved question as the server sends it, with its time as text. */
export type TurnWire = Omit<ExportedTurn, 'askedAt'> & { readonly askedAt: string };
interface TurnsWire {
    readonly turns: readonly TurnWire[];
    readonly next?: string;
}

/** The words of the copy, in the reader's language. */
export interface CopyWords {
    readonly title: string;
    readonly instructions: string;
    readonly memory: string;
    readonly chats: string;
    readonly nothing: string;
    readonly you: string;
    readonly assistant: string;
    readonly byAgent: string;
    readonly closed: string;
    readonly unnamed: string;
    readonly when: (iso: string) => string;
}

const MAX_WAITS = 5;

/** Reads one page, and waits as long as the server asks when a long copy goes over the requests of a minute. */
async function read<T>(url: string): Promise<T> {
    for (let waits = 0; ; waits += 1) {
        const res = await fetch(url, { cache: 'no-store' });
        if (res.ok) return (await res.json()) as T;
        if (res.status !== 429 || waits === MAX_WAITS) throw new Error('not read');
        const seconds = Math.min(60, Math.max(1, Number(res.headers.get('Retry-After')) || 10));
        await new Promise((resolve) => setTimeout(resolve, seconds * 1_000));
    }
}

/** All of it or an error, never a part: a copy with chats missing would look like the whole. */
export async function readEverything(apiUrl: (path: string) => string): Promise<{ facts: MemoriesWire['facts']; turns: TurnWire[] }> {
    const { facts } = await read<MemoriesWire>(apiUrl('/assistant/memories'));
    const turns: TurnWire[] = [];
    const places = new Set<string>();
    let after: string | undefined;
    do {
        const page: TurnsWire = await read(apiUrl(`/assistant/export${after === undefined ? '' : `?after=${encodeURIComponent(after)}`}`));
        turns.push(...page.turns);
        after = page.next;
        if (after !== undefined && places.has(after)) throw new Error('the same page twice');
        if (after !== undefined) places.add(after);
    } while (after !== undefined);
    return { facts, turns };
}

function attachmentText(attachment: AnswerAttachment, words: CopyWords): string {
    const lines =
        attachment.type === 'chart'
            ? attachment.points.map((p) => `${p.label ?? words.unnamed}: ${p.value}`)
            : [attachment.columns, ...attachment.rows].map((row) => row.map((cell) => String(cell ?? '').replace(/\s+/g, ' ')).join(' | '));
    return [`[${attachment.title}]`, ...lines].join('\n');
}

function answerText(turn: TurnWire, words: CopyWords): string {
    if (turn.byAgent) return words.byAgent;
    if (turn.closed) return words.closed;
    return [turn.answer ?? words.nothing, ...turn.attachments.map((a) => attachmentText(a, words))].join('\n\n');
}

const part = (title: string, body: string) => `${title}\n${'='.repeat(Math.min(60, title.length))}\n\n${body}`;

/** Everything as one text a person can read, newest chat first. */
export function copyText(instructions: string, facts: MemoriesWire['facts'], turns: readonly TurnWire[], words: CopyWords): string {
    const chats = new Map<string, TurnWire[]>();
    for (const turn of turns) chats.set(turn.chatId, [...(chats.get(turn.chatId) ?? []), turn]);
    const newestFirst = [...chats.values()].sort((a, b) => (b.at(-1)?.askedAt ?? '').localeCompare(a.at(-1)?.askedAt ?? ''));
    const chatText = (list: readonly TurnWire[]) =>
        [
            `--- ${list[0]?.chatTitle} ---`,
            ...list.map((turn) => `${words.you} (${words.when(turn.askedAt)}):\n${turn.question}\n\n${words.assistant}:\n${answerText(turn, words)}`),
        ].join('\n\n');
    return `${[
        words.title,
        part(words.instructions, instructions === '' ? words.nothing : instructions),
        part(words.memory, facts.length === 0 ? words.nothing : facts.map((f) => `- ${f.text}`).join('\n')),
        part(words.chats, newestFirst.length === 0 ? words.nothing : newestFirst.map(chatText).join('\n\n\n')),
    ].join('\n\n\n')}\n`;
}
