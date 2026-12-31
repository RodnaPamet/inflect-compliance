/**
 * Does every claim of an answer stand in the facts it names (Islestone module
 * 7.9)? Code decides, never a model: every id was sent, and every number, date
 * and key in a claim is one the named facts give. One fault and the whole
 * answer is dropped, because a reader cannot tell which of its sentences was
 * the invented one.
 *
 * The claim and the facts are read by the same reader (`grounds-reader.ts`),
 * so a figure written the way its fact has it is always found. Anything it cannot
 * place is a fault. A wrong refusal costs one answer, and a wrong pass
 * puts an invented figure in front of a person.
 *
 * WHAT IT CANNOT SEE: a true figure said of the wrong thing, "one" and the
 * ordinals in words ("the third"), a fraction in words other than a half, a sign
 * (−5 is read as 5), and every claim that holds no figure at all. That is why a
 * person reads and files the text, and why a module may add a check of its own.
 *
 * A fault is a code and the number of the claim, never a word of the answer.
 */
import type { WrittenClaim } from './question-message';
import { unescaped } from './question-message';
import { Grounds, normal, saidIn } from './grounds-reader';
import type { ModuleClaim, QuestionLimits, SentFact } from './question-types';

export type GroundFaultCode =
    | 'TOO_MANY_CLAIMS'
    | 'CLAIM_LENGTH'
    | 'NO_FACT'
    | 'UNKNOWN_FACT'
    | 'NUMBER_NOT_IN_FACTS'
    | 'DATE_NOT_IN_FACTS'
    | 'KEY_NOT_IN_FACTS'
    | 'LINK_OR_MARKUP'
    | 'HIDDEN_CHARACTERS';

export interface GroundFault {
    readonly code: GroundFaultCode;
    /** Which claim, from 1; 0 where the answer as a whole is at fault. */
    readonly claim: number;
}

const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/u;
/** Any address or tag, whether or not a fact has it: a text people file must not open or reach anything. */
const REACHES_OUT = /[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\bmailto:|@[\p{L}\p{N}]|<\/?[a-z!]|\]\(/iu;
const DOTTED_NAME = /(?<![\p{L}\p{N}.-])[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:[a-z]{2,}|бг)(?![\p{L}\p{N}])/giu;
/** A digit that is not one of ours, after the usual forms were folded into them. */
const FOREIGN_DIGIT = /(?![0-9])\p{N}/u;

export interface CheckedAnswer {
    /** The claims as a person may read them, their facts by the module's own ids. Empty where there is a fault. */
    readonly claims: readonly ModuleClaim[];
    readonly faults: readonly GroundFault[];
}

/**
 * Hold an answer to the facts that were sent. `sent` maps the ids the model saw
 * to them, in the message's order.
 */
export function checkGrounds(written: readonly WrittenClaim[], sent: ReadonlyMap<string, SentFact>, limits: QuestionLimits): CheckedAnswer {
    const faults: GroundFault[] = [];
    if (written.length > limits.claims) faults.push({ code: 'TOO_MANY_CLAIMS', claim: 0 });
    const claims = written.slice(0, limits.claims).map((claim, i): ModuleClaim => {
        const at = new Set<GroundFaultCode>();
        const text = unescaped(claim.text).normalize('NFC').replace(/[ \t\r\n\u00a0\u202f]+/g, ' ').trim();
        if (text === '' || text.length > limits.claimChars) at.add('CLAIM_LENGTH');
        const ids = [...new Set(claim.facts)];
        const named = ids.flatMap((id) => sent.get(id) ?? []);
        if (ids.length === 0) at.add('NO_FACT');
        if (named.length < ids.length) at.add('UNKNOWN_FACT');
        if (HIDDEN.test(text)) at.add('HIDDEN_CHARACTERS');
        if (REACHES_OUT.test(text)) at.add('LINK_OR_MARKUP');
        const reads = normal(text);
        if (FOREIGN_DIGIT.test(reads)) at.add('NUMBER_NOT_IN_FACTS');
        const grounds = new Grounds(named.flatMap((f) => Object.values(f.values)));
        if ([...reads.toLowerCase().matchAll(DOTTED_NAME)].some(([name]) => !grounds.names(name))) at.add('LINK_OR_MARKUP');
        for (const item of saidIn(reads)) if (!grounds.hold(item)) at.add(item.fault);
        faults.push(...[...at].map((code) => ({ code, claim: i + 1 })));
        return { part: claim.part, text, facts: [...new Set(named.map((f) => f.ref))] };
    });
    return { claims: faults.length > 0 ? [] : claims, faults };
}
