/**
 * The questions the modules may put to a model (Islestone module 7.9): one list
 * per granted module, each the module's own declaration
 * (`src/lib/modules/<m>/questions.ts`, imported here through a seam in
 * `eslint-rules/module-boundaries.js`). `docs/module-questions.md` says how one
 * is added.
 *
 * Two read this list. The door (`src/app-layer/usecases/module-answers.ts`) asks
 * nothing that is not on it. The evaluation (`skill-checks.ts`) holds every
 * recorded answer of a question to the same check as the door does.
 */
import { moduleOfSkill } from './agent-skills';
import type { GrantedModuleId } from './gate';
import { PM_QUESTIONS } from './pm/questions';
import { checkGrounds } from './question-grounds';
import { answerShape, readQuestion } from './question-message';
import { QUESTION_CEILINGS, type AnyModuleQuestion } from './question-types';

export const MODULE_QUESTIONS: Readonly<Record<GrantedModuleId, readonly AnyModuleQuestion[]>> = {
    CRM: [],
    ERP: [],
    PM: PM_QUESTIONS,
};

/** The question of this name, if its module declares one. */
export function moduleQuestionNamed(name: string): AnyModuleQuestion | null {
    const owner = moduleOfSkill(name);
    return (owner && MODULE_QUESTIONS[owner].find((q) => q.name === name)) ?? null;
}

/** What the evaluation sends beside a question's text, as its door does; null for a skill. */
export function questionFormat(name: string): { readonly type: 'json_schema'; readonly schema: object } | null {
    const question = moduleQuestionNamed(name);
    return question && { type: 'json_schema', schema: answerShape(question.parts).jsonSchema };
}

/** What a question asks for beyond the ceilings, or nothing. */
export function overCeilings({ limits }: AnyModuleQuestion): string[] {
    return (Object.keys(QUESTION_CEILINGS) as (keyof typeof QUESTION_CEILINGS)[]).filter((k) => limits[k] > QUESTION_CEILINGS[k] || limits[k] < 1);
}

/**
 * What is wrong with a recorded answer to an evaluation case, as the door would
 * find it: the case's input is the message the door sends, so its facts are
 * read back out of it. Faults are sentences here, for whoever reads a paid
 * run's log. The case is made up, and the log prints the answer beside them.
 */
export function questionAnswerFaults(question: AnyModuleQuestion, answer: string, input: string): { readonly faults: readonly string[]; readonly claims: number } {
    const facts = readQuestion(input);
    if (!facts) return { faults: ['the case\'s input is not the message the door would send'], claims: 0 };
    let written: unknown;
    try {
        written = JSON.parse(answer);
    } catch {
        return { faults: ['the answer is not JSON'], claims: 0 };
    }
    const shape = answerShape(question.parts).answer.safeParse(written);
    if (!shape.success) return { faults: shape.error.issues.map((i) => `${i.path.join('.') || 'the answer'}: ${i.message}`), claims: 0 };
    const { claims, faults } = checkGrounds(shape.data.claims, new Map(facts.map((f) => [f.ref, f])), question.limits);
    return {
        faults: faults.length > 0 ? faults.map((f) => (f.claim === 0 ? f.code : `claim ${f.claim}: ${f.code}`)) : (question.check?.(claims, facts) ?? []),
        claims: shape.data.claims.length,
    };
}
