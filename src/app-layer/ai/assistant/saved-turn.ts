/**
 * What a saved turn keeps, and how it comes back (docs/assistant.md, "Saved
 * chats").
 *
 * It keeps the EVENTS the window was sent, and the window draws a saved turn by
 * reading them again. So there is one code that draws an answer, and a saved
 * one cannot come to look different from a new one.
 *
 * The answer's words are kept apart, so that a search opens no charts, and its
 * seal is not kept: whoever reads the chat back makes a new one over the words.
 *
 * Pure.
 *
 * @module ai/assistant/saved-turn
 */
import type { AssistantAccess } from '@/lib/modules/assistant-access';

import type { AssistantStreamEvent } from './stream-events';

/** The most characters of charts and files kept with one answer. What does not fit is counted and said. */
export const SAVED_ATTACHMENTS_MAX_CHARS = 300_000;

export interface SavedTurn {
    readonly answer: string;
    /** The events, as JSON, without the answer's words and its seal. */
    readonly replay: string;
}

/** `null` where the turn brought no answer: a refused question is not saved. */
export function savedTurnOf(events: readonly AssistantStreamEvent[]): SavedTurn | null {
    const answer = events.find((e) => e.type === 'answer');
    if (answer === undefined || answer.type !== 'answer' || events.some((e) => e.type === 'refusal')) return null;
    const kept = events.flatMap((event): object[] => {
        switch (event.type) {
            case 'thinking':
            case 'saved':
            // Gone from memory when its person deletes it, and so not kept here.
            case 'remembered':
                return [];
            case 'answer': {
                const { text: _text, seal: _seal, ...rest } = event;
                return [rest];
            }
            case 'attachments': {
                let room = SAVED_ATTACHMENTS_MAX_CHARS;
                const attachments = event.attachments.filter((a) => {
                    const size = JSON.stringify(a).length;
                    if (size > room) return false;
                    room -= size;
                    return true;
                });
                const leftOut = event.attachments.length - attachments.length;
                return [{ ...event, attachments, ...(leftOut === 0 ? {} : { leftOut }) }];
            }
            default:
                return [event];
        }
    });
    return { answer: answer.text, replay: JSON.stringify(kept) };
}

/** The events of a saved turn, for the window. A replay that cannot be read leaves the words, which are what was asked for. */
export function replayedEvents(answer: string, seal: string, replay: string | null): AssistantStreamEvent[] {
    let kept: unknown = null;
    try {
        kept = JSON.parse(replay ?? '');
    } catch {
        kept = null;
    }
    const events = Array.isArray(kept) ? (kept as AssistantStreamEvent[]) : [];
    if (!events.some((e) => e?.type === 'answer')) {
        return [{ type: 'answer', text: answer, seal }, { type: 'done', truncatedAny: false }];
    }
    return [
        ...events.map((e) => (e.type === 'answer' ? { ...e, text: answer, seal } : e)),
        ...(events.some((e) => e.type === 'done') ? [] : [{ type: 'done', truncatedAny: false } as const]),
    ];
}

/**
 * What a chat may repeat, so what its person must still have to open it: the
 * compliance product where the assistant covered it, and every permission they had
 * in the products it read from (`tool-keys.ts`).
 */
export interface ChatCover {
    readonly compliance: boolean;
    readonly keys: readonly string[];
}

/** The tools a turn's events say were called. */
export const toolsCalledIn = (events: readonly AssistantStreamEvent[]): string[] => [
    ...new Set(events.flatMap((e) => (e.type === 'tool_result' ? [e.name] : []))),
];

/** What either may repeat. */
export const joinedCover = (a: ChatCover, b: ChatCover): ChatCover => ({
    compliance: a.compliance || b.compliance,
    keys: [...new Set([...a.keys, ...b.keys])],
});

/** Whether somebody who now has `access`, and the permissions `holds` knows, may open a chat of that cover. Proposing is not asked: a chat only shows. */
export function mayOpenChat(access: AssistantAccess | null, holds: (key: string) => boolean, cover: ChatCover): boolean {
    return access !== null && (access.compliance || !cover.compliance) && cover.keys.every(holds);
}

const TITLE_MAX_CHARS = 80;

/** A chat is called by the start of its first question. */
export function chatTitleOf(question: string): string {
    const line = question.trim().replace(/\s+/g, ' ');
    if (line.length <= TITLE_MAX_CHARS) return line;
    const head = line.slice(0, TITLE_MAX_CHARS);
    const space = head.lastIndexOf(' ');
    return `${(space > TITLE_MAX_CHARS / 2 ? head.slice(0, space) : head).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

/** Text as a search compares it: any case, and one form for letters written two ways. */
const folded = (text: string): string => text.normalize('NFC').toLocaleLowerCase();

const EXCERPT_BEFORE = 40;
const EXCERPT_CHARS = 160;

/** The words around the first match of `query`, or `null`. */
export function excerptAround(text: string, query: string, chars = EXCERPT_CHARS): string | null {
    const line = text.replace(/\s+/g, ' ');
    const at = folded(line).indexOf(folded(query.trim().replace(/\s+/g, ' ')));
    if (at === -1) return null;
    const from = Math.max(0, at - EXCERPT_BEFORE);
    const cut = line.slice(from, from + chars).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');
    return `${from > 0 ? '…' : ''}${cut}${from + chars < line.length ? '…' : ''}`;
}
