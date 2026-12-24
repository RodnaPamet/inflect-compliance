/**
 * THE CHECKS A FACT PASSES BEFORE AN AGENT MAY REMEMBER IT (agent memory;
 * `docs/agent-memory-design.md`, D-MEM-8, D-MEM-11 and D-MEM-12).
 *
 * Two callers and one answer: the remember step, for the facts it draws from a
 * run (`tool-runner/remember.ts`), and a person's starting facts
 * (`usecases/agent-memory.ts`). Whatever is refused for a run is refused for a
 * person, because a recalled fact reaches the model the same way whoever wrote
 * it.
 *
 * Every check reads the text the store will keep: markup is taken out first, or
 * an order or an address split by a tag would pass here and be kept whole. In
 * order: the kind, an order to the agent, a fact the caller already knows, both
 * guards, words the cleaning took out, and people.
 *
 * An address in angle brackets (`Ivan Petrov <ivan@acme.com>`, as mail programs
 * copy it) is taken out of them first, because the cleaning reads it as a tag.
 * A fact that still loses an address is refused: kept, it would name a person no
 * erasure finds. One that loses words is refused when a person wrote it, because
 * they would read it back as something else than what they wrote.
 *
 * The answer is per fact, in the facts' order, with a code and never a rule id:
 * which wording was caught would tell somebody how to reword it. No text is
 * logged here. The guards audit what they flag, by rule id only.
 *
 * The caller refuses the whole list first when the workspace's guard is in
 * audit mode, where a flagged text would read as clean.
 */
import type { RequestContext } from '../types';
import { guardEgress, guardUntrustedInput } from '../ai/guard';
import { stepVerdictOf } from '@/lib/agentic/engine-tools';
import type { AgentMemoryCategory } from '@/lib/agentic/memory/categories';
import { memoryDirectiveOf, personMentionsOf, personRuleOf } from '@/lib/agentic/memory/remember-rules';
import type { MemoryFactRefusal } from '@/lib/agentic/memory/starting-facts';
import { decodeHtmlEntities, sanitizePlainText } from '@/lib/security/sanitize';
import { membersByEmail } from './agent-memory-people';

/** Facts whose guards run at the same time: a remote guard is called twice per fact. */
const GUARDS_AT_ONCE = 5;

export interface MemoryFactInput {
    readonly text: string;
    readonly category: AgentMemoryCategory;
    /** The caller's own word that the fact is about a person. Absent: not said. */
    readonly namesPerson?: boolean;
}

export type ScreenedMemoryFact =
    | {
          readonly ok: true;
          /** The text the store keeps. */
          readonly text: string;
          readonly category: AgentMemoryCategory;
          /** The one ACTIVE member whose address the fact names, or null. */
          readonly subjectUserId: string | null;
      }
    | { readonly ok: false; readonly text: string; readonly reason: MemoryFactRefusal };

export interface ScreenMemoryFactsOptions {
    /** The kinds the agent's version keeps. */
    readonly categories: readonly AgentMemoryCategory[];
    /** The guard audit's source, one per fact: `<source>:<index>`. */
    readonly source: string;
    /** The longest cleaned text admitted. */
    readonly maxChars: number;
    /** Refuse a fact the cleaning would take words out of, instead of keeping what is left. */
    readonly wholeText?: boolean;
    /** Whether the caller already knows this fact (a run, what it recalled). */
    readonly known?: (text: string) => boolean;
}

const BRACKETED_ADDRESS = /<(?:mailto:)?([^<>\s@]+@[^<>\s@]+)>/gi;
/** A tag that only formats, with nothing but `name=value` attributes. `<b and c>` is not one. */
const FORMATTING_TAG =
    /<\/?(?:a|abbr|b|big|blockquote|br|center|cite|code|dd|del|div|dl|dt|em|font|h[1-6]|hr|i|ins|kbd|li|mark|ol|p|pre|q|s|small|span|strike|strong|sub|sup|table|tbody|td|tfoot|th|thead|tr|tt|u|ul|var)(?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+))*\s*\/?>/gi;

/** The text with every layer of encoding off, for comparing only. */
function decoded(text: string): string {
    let current = text;
    for (let i = 0; i < 10; i++) {
        const next = decodeHtmlEntities(current);
        if (next === current) break;
        current = next;
    }
    return current;
}

/** What the cleaning took out of a fact besides formatting, or null. */
function lossOf(given: string, cleaned: string, wholeText: boolean): MemoryFactRefusal | null {
    const before = decoded(given);
    if (!before.includes('<')) return null;
    const words = (t: string) => t.replace(/\s+/g, '');
    if (wholeText && words(before.replace(FORMATTING_TAG, '')) !== words(cleaned)) return 'TEXT_WOULD_BE_LOST';
    const left = new Set(personMentionsOf(cleaned).emails);
    return personMentionsOf(before).emails.every((e) => left.has(e)) ? null : 'PERSON_WITHOUT_ADDRESS';
}

type Cleaned = {
    /** As the caller wrote it, addresses out of their brackets. */
    readonly given: string;
    readonly text: string;
    readonly category: AgentMemoryCategory;
    readonly namesPerson: boolean;
};

export async function screenMemoryFacts(
    ctx: RequestContext,
    facts: readonly MemoryFactInput[],
    options: ScreenMemoryFactsOptions,
): Promise<ScreenedMemoryFact[]> {
    const allowed = new Set<string>(options.categories);
    const cleaned = facts.map((f): Cleaned => {
        const given = f.text.replace(BRACKETED_ADDRESS, '$1').trim();
        return { given, text: sanitizePlainText(given).trim(), category: f.category, namesPerson: f.namesPerson === true };
    });
    const refused = cleaned.map((f): MemoryFactRefusal | null => {
        if (f.text.length === 0) return 'EMPTY';
        // One cleaning peels nine encoding layers. Text with more would read
        // as harmless here, and the store's own cleaning would peel the rest.
        if (sanitizePlainText(f.text).trim() !== f.text) return 'LOOKS_LIKE_ATTACK';
        if (f.text.length > options.maxChars) return 'TOO_LONG';
        if (!allowed.has(f.category)) return 'KIND_NOT_USED';
        if (memoryDirectiveOf(f.text) !== null) return 'READS_AS_ORDER';
        if (options.known?.(f.text) === true) return 'ALREADY_KNOWN';
        return null;
    });

    const toScan = cleaned.flatMap((_, i) => (refused[i] === null ? [i] : []));
    for (let start = 0; start < toScan.length; start += GUARDS_AT_ONCE) {
        await Promise.all(
            toScan.slice(start, start + GUARDS_AT_ONCE).map(async (i) => {
                const source = `${options.source}:${i}`;
                const [injection, egress] = await Promise.all([
                    guardUntrustedInput(ctx, cleaned[i].text, { source }),
                    guardEgress(ctx, cleaned[i].text, { source }),
                ]);
                if (stepVerdictOf(injection) !== 'CLEAN') refused[i] = 'LOOKS_LIKE_ATTACK';
                else if (stepVerdictOf(egress) !== 'CLEAN') refused[i] = 'LOOKS_LIKE_SECRET';
            }),
        );
    }

    // After the guards, so a planted line is called what it is.
    const lost = cleaned.map((f, i) => (refused[i] === null ? lossOf(f.given, f.text, options.wholeText === true) : null));

    const rules = cleaned.map((f, i) => (refused[i] === null && lost[i] === null ? personRuleOf(f) : null));
    const members = await membersByEmail(
        ctx,
        rules.flatMap((r) => (r?.kind === 'LINK' ? [r.email] : [])),
    );
    return cleaned.map((f, i): ScreenedMemoryFact => {
        const held = refused[i];
        if (held !== null) return { ok: false, text: f.text, reason: held };
        // Shown as written: what is left is not what the person looks for.
        if (lost[i] !== null) return { ok: false, text: f.given, reason: lost[i]! };
        const rule = rules[i]!;
        if (rule.kind === 'KEEP') return { ok: true, text: f.text, category: f.category, subjectUserId: null };
        if (rule.kind === 'DROP') return { ok: false, text: f.text, reason: droppedPersonReason(f.text) };
        const member = members.get(rule.email);
        return member === undefined
            ? { ok: false, text: f.text, reason: 'NOT_A_MEMBER' }
            : { ok: true, text: f.text, category: f.category, subjectUserId: member };
    });
}

/** Which half of D-MEM-8 a fact about a person broke. */
function droppedPersonReason(text: string): MemoryFactRefusal {
    const mentions = personMentionsOf(text);
    if (mentions.hasPhone) return 'PERSONAL_NUMBER';
    return mentions.emails.length > 1 ? 'SEVERAL_PEOPLE' : 'PERSON_WITHOUT_ADDRESS';
}
