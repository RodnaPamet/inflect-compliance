/**
 * A check of a model's answer that a module's code makes (Islestone module
 * 7.1b). A skill's evaluation set grades an answer by phrases it must and must
 * not hold (`evaluation-record.ts`). Where the answer is something the module's
 * own code can read, such as a plan, a phrase says little: the case names a
 * check instead, and the gate runs it again on the raw answer every time, as it
 * counts the phrases again. No model grades anything.
 *
 * Pure: the answer, what the case expects and what the case gave the model in, the faults out. No database,
 * no clock and no `@/env`, because a verdict must be the same on every machine.
 */
import type { z } from 'zod';

export interface AnswerCheckResult {
    /** What is wrong with the answer, a sentence each; none is a pass. */
    readonly faults: readonly string[];
    /** What the answer would propose, as the review queue would store it: the platform asks its content guard about it. */
    readonly proposal?: unknown;
}

export interface ModuleAnswerCheck<Expected = unknown> {
    /** `<module>-<name>`, as a skill's: only the module's own skills may ask it. */
    readonly name: string;
    /** What a case says beside the name; a case that says anything else is malformed. */
    readonly expected: z.ZodType<Expected>;
    /** `input` is what the model was given, for a check that holds the answer to it. */
    readonly run: (answer: string, expected: Expected, input: string) => AnswerCheckResult;
}
