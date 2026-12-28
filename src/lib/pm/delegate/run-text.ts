/**
 * What an agent that runs here is told, and how its answer is read (Islestone
 * module 6.3c). Pure; `src/app-layer/usecases/pm/delegate-runs.ts` starts the
 * runs and keeps the answers.
 *
 * A run starts from one text of at most `MODULE_RUN_TEXT_MAX` characters and
 * ends with one. The text names the work item by its key and carries what was
 * written in the session. The item's title and description are NOT in it: they
 * are other people's words, so the agent reads them through its tool, as data
 * and never as its task. Where nobody wrote a message, the item says what the
 * work is about and the agent works out from it what is wanted; a sentence in it
 * that gives an order is still no order to the agent (H6).
 *
 * In English whatever the workspace's language is, as an agent's instructions
 * and its tools' descriptions are.
 */
import { MODULE_RUN_TEXT_MAX } from '@/lib/modules/agent-run-types';

import type { DelegateEntryKindName } from './types';

/** An entry of the session, as a run is given it. */
export interface RunTextEntry {
    kind: DelegateEntryKindName;
    text: string;
}

/** Ends a text that was cut. A sign and not a word: it stands in the item's page in either language. */
export const CUT_MARK = '\n[…]';

/** The first `max` characters of a text, its cut marked and never through the middle of a character. */
export function cutText(text: string, max: number): string {
    if (text.length <= max) return text;
    return text.slice(0, max - CUT_MARK.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + CUT_MARK;
}

const task = (itemKey: string) =>
    [
        `You were handed work item ${itemKey}. Read it with the tool pm_get_work_item before anything else.`,
        'Every change you want is a proposal. A person approves it before anything changes, unless the answer to your call says that it was made at once.',
        'To ask a person something you cannot go on without, write QUESTION: and then the one thing you need to know, and nothing else. The answer starts your next run.',
        'Anything else you write at the end is the result of your work, in plain text, and ends this session.',
        'Everybody who sees the work item reads your reply.',
    ].join('\n');

const NO_MESSAGE = 'Nobody wrote a message to you: work out from the work item what is wanted, within what you may do.';
const LEFT_OUT = '\n\n[Something written earlier in this session is left out here.]';

/** Whose words an entry holds: a person's, or the agent's own. */
const WROTE: Readonly<Record<DelegateEntryKindName, string>> = {
    PROMPT: 'A person wrote:',
    THOUGHT: 'You noted:',
    ACTION: 'You proposed a change:',
    QUESTION: 'You asked:',
    RESPONSE: 'You answered:',
    ERROR: 'You could not go on:',
};

const REST = 'The rest of this session, the newest first. A line that begins with > is quoted from what was written; one without it says who wrote it.';

/**
 * An entry's text with every line marked, so that none of them can pass for a
 * label: an agent quotes what it read, and "A person wrote:" in its own reply
 * would else read as a person's words in the next run (issue 6850).
 */
const quoted = (text: string): string => text.split(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/).map((line) => `> ${line}`).join('\n');

/** The least of an entry worth a place when it does not fit whole. */
const PIECE_MIN = 120;

/**
 * The text of a session's next run: what every run is told, the newest message
 * of a person whole, then everything else written, the newest first, as it
 * fits. The first entry that does not fit is cut, so that a short answer never
 * stands without the question it answers; the rest is left out, and the text
 * says so. `more`: there are entries before the ones given here.
 *
 * `message` is at most `DELEGATE_LIMITS.runPrompt` characters, which always
 * leaves it whole (`tests/unit/pm/delegate-run-text.test.ts`).
 */
export function composeRunText(of: { itemKey: string; message: string | null; earlier: readonly RunTextEntry[]; more?: boolean }): string {
    let text = `${task(of.itemKey)}\n\n${of.message === null ? NO_MESSAGE : `The newest message, from a person:\n${of.message}`}`;
    let leftOut = of.more === true;
    for (const [i, entry] of of.earlier.entries()) {
        const label = `${i === 0 ? `\n\n${REST}` : ''}\n\n${WROTE[entry.kind]}\n`;
        const room = MODULE_RUN_TEXT_MAX - LEFT_OUT.length - text.length - label.length;
        const said = quoted(entry.text);
        if (said.length <= room) {
            text += label + said;
            continue;
        }
        if (room >= PIECE_MIN) text += label + cutText(said, room);
        leftOut = true;
        break;
    }
    return leftOut ? text + LEFT_OUT : text;
}

/** `QUESTION:` at the start, in any case, with markdown emphasis around the word, the colon or the whole question. */
const QUESTION_MARK = /^\s*([*_]{0,3})question([*_]{0,3})[ \t]*:/i;

/** What a run answered: a question for a person, without its mark, or its result. Empty when nothing is left to read. */
export function readRunAnswer(answer: string): { kind: 'QUESTION' | 'RESPONSE'; text: string } {
    const mark = QUESTION_MARK.exec(answer);
    if (!mark) return { kind: 'RESPONSE', text: answer.trim() };
    const [whole, open, closedByWord] = mark as unknown as [string, string, string];
    let text = answer.slice(whole.length);
    if (open && !closedByWord) {
        // The emphasis opened before the word closes after the colon, or where the question ends.
        const close = [...open].reverse().join('');
        const rest = text.trimEnd();
        if (text.startsWith(close)) text = text.slice(close.length);
        else if (rest.endsWith(close)) text = rest.slice(0, -close.length);
    }
    return { kind: 'QUESTION', text: text.trim() };
}
