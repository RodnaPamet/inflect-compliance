/**
 * `save_memory`: the assistant keeps something the person has just said about
 * themselves (docs/assistant.md, "Memory").
 *
 * ═══ ONLY WHAT THE PERSON TYPED ═══
 *
 * The tool takes the person's exact words and finds them in this question
 * (`ownWords`). So a line planted in a record, a file or an earlier answer has
 * no way in, however the model is talked round. It also answers no once
 * anything was read in this turn, so nothing that was read can even choose
 * which of the person's words are kept.
 *
 * It holds no access: `save` is the caller's, under the person's own session.
 *
 * @module ai/assistant/memory-tool
 */
import { z } from 'zod';

import { ASSISTANT_MEMORY_FACT_MAX_CHARS } from './limits';
import { ownWords, type MemoryRefusal } from './memory';
import type { LoopTool } from './tool-loop';

export const SAVE_MEMORY = 'save_memory';

/** The most facts kept from one question. */
export const MAX_SAVED_PER_TURN = 3;

const Args = z.object({ words: z.string().min(1).max(2_000), aboutSomebodyElse: z.boolean() }).strict();

const SCHEMA = {
    type: 'object',
    properties: {
        words: {
            type: 'string',
            maxLength: ASSISTANT_MEMORY_FACT_MAX_CHARS,
            description:
                'The person\'s exact words from their latest question, copied without any change: a whole statement, never a part that leaves out a "not".',
        },
        aboutSomebodyElse: { type: 'boolean', description: 'Whether the words name or describe anybody other than the person asking.' },
    },
    required: ['words', 'aboutSomebodyElse'],
    additionalProperties: false,
} as const;

/** Said to the model, in words it can pass on. */
const WHY_NOT: Readonly<Record<MemoryRefusal, string>> = {
    EMPTY: 'nothing is left of these words once their formatting is removed.',
    TOO_LONG: `a memory can have up to ${ASSISTANT_MEMORY_FACT_MAX_CHARS} characters. Choose a shorter statement.`,
    READS_AS_ORDER: 'it reads as an instruction. The person can write it as an instruction on their My assistant page.',
    LOOKS_LIKE_ATTACK: 'the content guard refused it.',
    LOOKS_LIKE_SECRET: 'it looks like it holds a password, a key or another secret.',
    TEXT_WOULD_BE_LOST: 'part of it would be lost because of a < or > sign.',
    PERSONAL_NUMBER: 'it holds a telephone number or a personal number.',
    SOMEBODY_ELSE: 'it is about somebody else. Only what a person says about themselves is remembered.',
    ALREADY_KNOWN: 'it is already remembered.',
    NO_ROOM: 'the memory is full. The person can delete something on their My assistant page.',
};

const no = (why: string): string => JSON.stringify({ saved: false, why });

export interface MemoryToolDeps {
    readonly question: string;
    /** Whether anything was read in this turn. */
    readonly hasRead: () => boolean;
    readonly save: (words: string, aboutSomebodyElse: boolean) => Promise<{ readonly saved: true } | { readonly saved: false; readonly reason: MemoryRefusal }>;
}

export function memoryTool({ question, hasRead, save }: MemoryToolDeps): LoopTool {
    let saved = 0;
    return {
        name: SAVE_MEMORY,
        description:
            'Remember something lasting the person says about themselves in their latest question, for their later questions. ' +
            'Takes their exact words. Call it before any other tool. The person sees it at once and can undo it.',
        jsonSchema: SCHEMA,
        run: async (args) => {
            const read = Args.safeParse(args);
            if (!read.success) return no('give "words" and "aboutSomebodyElse".');
            if (hasRead()) return no('something was already read for this question, and a memory is saved before that. The person can add it on their My assistant page.');
            if (saved >= MAX_SAVED_PER_TURN) return no(`at most ${MAX_SAVED_PER_TURN} are saved from one question.`);
            const words = ownWords(question, read.data.words);
            if (words === null) return no('these are not the person\'s own words in their latest question. Copy them exactly.');
            const outcome = await save(words, read.data.aboutSomebodyElse);
            if (!outcome.saved) return no(WHY_NOT[outcome.reason]);
            saved += 1;
            return JSON.stringify({ saved: true });
        },
    };
}
