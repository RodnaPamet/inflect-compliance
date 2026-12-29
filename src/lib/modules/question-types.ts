/**
 * What a granted module says of a question it may put to a model (Islestone
 * module 7.9, owner decision 852). `docs/module-questions.md` is the how-to.
 *
 * A module names its question, the keys it needs, the facts it rests on and the
 * shape of the answer. The Platform asks it (`src/app-layer/usecases/module-answers.ts`)
 * and owns everything else: who may ask, consent, residency, the daily number,
 * the guards, the call, the check that every claim stands in the facts, the
 * decision log. No prompt, no provider, no model and no key is ever the
 * module's, so none of them stands in these types.
 *
 * Types alone, but for the ceilings: a declaration is read by the evaluation
 * gate too, which runs with no database, so `facts` loads its use case itself
 * (`import()`), when it is called.
 */
import type { RequestContext } from '@/app-layer/types';

export type FactValue = string | number | boolean | null;

/** One thing the module knows, as the person who asks may see it. */
export interface ModuleFact {
    /**
     * The module's own id for it. It comes back on each claim that rests on it, and
     * it is never sent. A text too long for one fact goes in pieces, and their ids
     * end in `:1`, `:2`, `:3`: the guard reads those as the one text they are.
     */
    readonly ref: string;
    /**
     * What is sent, by a camelCase name the model reads. A day is `YYYY-MM-DD`;
     * a figure is written as a text should give it (45, not 0.45). A `null` or
     * an empty text is left out.
     */
    readonly values: Readonly<Record<string, FactValue>>;
}

/** A fact as it was sent, every value the text the model read. */
export interface SentFact {
    /** The module's id. In an evaluation, which has none, the id the case gives. */
    readonly ref: string;
    readonly values: Readonly<Record<string, string>>;
}

/** One statement of an answer that passed every check. */
export interface ModuleClaim {
    /** Which of the question's `parts` it belongs to. */
    readonly part: string;
    readonly text: string;
    /** The `ref`s of the facts it rests on, at least one. */
    readonly facts: readonly string[];
}

/** What a question allows itself, within `QUESTION_CEILINGS`. */
export interface QuestionLimits {
    readonly facts: number;
    readonly claims: number;
    readonly claimChars: number;
}

export interface ModuleQuestion<Input = unknown> {
    /**
     * `<module>-<name>`, and the name of its directory in the module's `skills/`:
     * the fixed instructions, the evaluation set and the record are there.
     */
    readonly name: string;
    /** Dotted permission keys (`pm.view`). The person must hold every one. */
    readonly keys: readonly [string, ...string[]];
    /** What a claim may belong to, such as a report's sections. A closed list, so no answer invents a heading. */
    readonly parts: readonly [string, ...string[]];
    readonly limits: QuestionLimits;
    /** Read the facts, with the module's own use cases and as this person: what they may not see is not a fact. */
    readonly facts: (ctx: RequestContext, input: Input) => Promise<readonly ModuleFact[]>;
    /**
     * What only the module can tell is wrong with an answer, a short sentence
     * each. It runs in the evaluation too, so: no database, no clock.
     */
    readonly check?: (claims: readonly ModuleClaim[], facts: readonly SentFact[]) => readonly string[];
}

/** A question of any input, for a list of them. Only its own module can call `facts`. */
export type AnyModuleQuestion = ModuleQuestion<never>;

/** The most any question may allow itself. */
export const QUESTION_CEILINGS: QuestionLimits = { facts: 300, claims: 40, claimChars: 600 };

/** The longest a fact's value may be, and the whole message. A longer one is refused, never cut: half a text is another fact. */
export const FACT_VALUE_CHARS = 1_000;
export const QUESTION_MESSAGE_CHARS = 60_000;

/** The languages an answer is asked in. */
export const ANSWER_LANGUAGES = { en: 'English', bg: 'Bulgarian' } as const;
export type AnswerLanguage = keyof typeof ANSWER_LANGUAGES;
