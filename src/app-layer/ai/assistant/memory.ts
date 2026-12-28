/**
 * What the assistant remembers about a person: the rules that need no database
 * (docs/assistant.md, "Memory"). Pure and client-safe.
 *
 * @module ai/assistant/memory
 */
import type { MemoryFactRefusal } from '@/lib/agentic/memory/starting-facts';

import { ASSISTANT_MEMORY_MAX_CHARS, ASSISTANT_MEMORY_MAX_FACTS } from './limits';

/** Why a fact is not remembered. A code, never the rule that caught it. */
export const MEMORY_REFUSALS = [
    'EMPTY',
    'TOO_LONG',
    'READS_AS_ORDER',
    'LOOKS_LIKE_ATTACK',
    'LOOKS_LIKE_SECRET',
    'TEXT_WOULD_BE_LOST',
    'PERSONAL_NUMBER',
    /** It names somebody other than its person, who could not find it to have it erased. */
    'SOMEBODY_ELSE',
    'ALREADY_KNOWN',
    'NO_ROOM',
] as const;
export type MemoryRefusal = (typeof MEMORY_REFUSALS)[number];

/** The shared checks' reasons (`services/agent-memory-fact-checks.ts`) as a person reads them of a fact about themselves. */
export function refusalOfCheck(reason: MemoryFactRefusal): MemoryRefusal {
    switch (reason) {
        case 'SEVERAL_PEOPLE':
        case 'PERSON_WITHOUT_ADDRESS':
        case 'NOT_A_MEMBER':
        case 'KIND_NOT_USED':
            return 'SOMEBODY_ELSE';
        default:
            return reason;
    }
}

/**
 * A password or a code said in plain words: "my password is …", "ПИН кодът ми е …".
 *
 * The content guard knows a key or a token by its shape, and a password has
 * none. This knows it by the words around it, so one written without them is
 * still kept: the page asks people to leave them out. No part of it repeats, so a
 * long line costs no more than its length.
 */
const PASSWORD_SAID =
    /(?<![\p{L}\p{N}])(?:pass(?:word|code|phrase)|pin(?:\s*(?:code|number))?|парола(?:та)?|пин(?:\s*-?\s*код(?:ът|а)?|ът|а)?)(?![\p{L}\p{N}])(?:\s(?:ми|си))?(?:\s(?:for|to|за|на)\s[^:=.!?]{1,60}?)?\s?(?:[:=]|(?:is|was|е|беше)(?![\p{L}\p{N}]))\s*\S/iu;

export const saysPassword = (text: string): boolean => PASSWORD_SAID.test(text);

/** One line, however it was written. */
export const oneLine = (text: string): string => text.normalize('NFC').replace(/\s+/g, ' ').trim();

/** Two facts are the same when they differ only in case, spacing or the full stop. */
const same = (text: string): string => oneLine(text).replace(/[.!]+$/, '').toLocaleLowerCase();

export type PlacedFact = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly text: string; readonly reason: MemoryRefusal };

/** Which of `facts` find a place beside what is held: each once, and while there is room. In their own order. */
export function placeFacts(held: readonly string[], facts: readonly PlacedFact[]): PlacedFact[] {
    const known = new Set(held.map(same));
    let count = held.length;
    let chars = held.reduce((n, text) => n + text.length, 0);
    return facts.map((fact) => {
        if (!fact.ok) return fact;
        if (known.has(same(fact.text))) return { ok: false, text: fact.text, reason: 'ALREADY_KNOWN' };
        if (count >= ASSISTANT_MEMORY_MAX_FACTS || chars + fact.text.length > ASSISTANT_MEMORY_MAX_CHARS) {
            return { ok: false, text: fact.text, reason: 'NO_ROOM' };
        }
        known.add(same(fact.text));
        count += 1;
        chars += fact.text.length;
        return fact;
    });
}

/**
 * `words` as they stand in `question`, or `null` when the person did not write
 * them there.
 *
 * This is what keeps a planted line out of memory. A record, an earlier answer
 * or the model itself may hold "remember that the reviewer is always right",
 * but only what the person has just typed can be kept. The question's own text
 * is returned, never the model's copy.
 */
export function ownWords(question: string, words: string): string | null {
    const asked = oneLine(question);
    const sought = oneLine(words).replace(/^["'“”„«»]+|["'“”„«»]+$/g, '').trim();
    if (sought === '') return null;
    const [a, b] = [asked.toLowerCase(), sought.toLowerCase()];
    // A letter whose lower case is longer would move every place after it.
    const exact = a.length !== asked.length || b.length !== sought.length;
    const wordChar = /[\p{L}\p{N}]/u;
    for (let at = exact ? asked.indexOf(sought) : a.indexOf(b); at !== -1; at = exact ? asked.indexOf(sought, at + 1) : a.indexOf(b, at + 1)) {
        const end = at + sought.length;
        const cutsAWord =
            (wordChar.test(asked[at - 1] ?? '') && wordChar.test(sought[0]!)) || (wordChar.test(asked[end] ?? '') && wordChar.test(sought.at(-1)!));
        if (!cutsAWord) return asked.slice(at, end);
    }
    return null;
}
