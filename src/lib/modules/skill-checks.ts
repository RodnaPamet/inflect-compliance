/**
 * The modules' checks of a skill's evaluation answers (Islestone module 7.1b;
 * U25): one list per granted module, each the module's own declaration
 * (`src/lib/modules/<m>/skill-checks.ts`, imported here through a seam in
 * `eslint-rules/module-boundaries.js`). Its one reader is the evaluation
 * record's own check (`src/lib/agentic/flue/skills/evaluation-record.ts`), which
 * the mount gate and the recorder both call.
 *
 * What an answer would propose is also asked of the content guard here, with
 * the function the review queue asks (`guardAgentProposal`). A proposal it would
 * quarantine reaches no reviewer, so it is a fault, and it is told apart from
 * the others: the recorder counts them.
 *
 * A module's question (7.9, `./questions.ts`) is its own check: each case of its
 * set names the question, and the answer is held to the facts of the case as
 * the door holds a real one to the facts it sent.
 */
import { z } from 'zod';

import { guardAgentProposal, type AgentGuardVerdict } from '@/app-layer/ai/guard/proposal-guard';

import { moduleOfSkill } from './agent-skills';
import type { GrantedModuleId } from './gate';
import { PM_ANSWER_CHECKS } from './pm/skill-checks';
import { moduleQuestionNamed, questionAnswerFaults } from './questions';
import type { ModuleAnswerCheck } from './skill-check-types';

export const MODULE_ANSWER_CHECKS: Readonly<Record<GrantedModuleId, readonly ModuleAnswerCheck[]>> = {
    CRM: [],
    ERP: [],
    PM: PM_ANSWER_CHECKS,
};

/** What an evaluation case asks of an answer beside its phrases. */
export interface AskedAnswerCheck {
    readonly name: string;
    /** What the check is told, in its own shape. */
    readonly expected: Readonly<Record<string, unknown>>;
}

export interface AnswerCheckVerdict {
    readonly faults: readonly string[];
    /** The content guard's word on what the answer proposes; null where it proposes nothing. */
    readonly guard: { readonly verdict: AgentGuardVerdict; readonly ruleIds: readonly string[] } | null;
}

/** The fewest and the most claims a right answer to the case has: a guess where the facts are silent is one too many. */
const QuestionExpected = z.object({ claims: z.tuple([z.number().int().min(0), z.number().int().min(0)]) }).strict();

function questionCheck(name: string): ModuleAnswerCheck<z.infer<typeof QuestionExpected>> | null {
    const question = moduleQuestionNamed(name);
    return question && {
        name,
        expected: QuestionExpected,
        run: (answer, { claims: [fewest, most] }, input) => {
            const { faults, claims } = questionAnswerFaults(question, answer, input);
            return { faults: faults.length === 0 && (claims < fewest || claims > most) ? [`it holds ${claims} claims, and the case asks for ${fewest} to ${most}`] : faults };
        },
    };
}

function checkNamed(name: string): ModuleAnswerCheck | null {
    const owner = moduleOfSkill(name);
    return (owner && MODULE_ANSWER_CHECKS[owner].find((c) => c.name === name)) ?? (questionCheck(name) as ModuleAnswerCheck | null);
}

/** Why a set of this skill may not ask this check, or may not go without one; null when it may. */
export function answerCheckRefusal(skill: string, asked: AskedAnswerCheck | undefined): string | null {
    if (moduleQuestionNamed(skill) && asked?.name !== skill) return `a case of the question ${skill} names it as its check, which holds the answer to the facts`;
    if (!asked) return null;
    const { name, expected } = asked;
    const check = checkNamed(name);
    if (!check) return `there is no answer check called ${name}`;
    if (moduleOfSkill(skill) !== moduleOfSkill(name)) return `${name} is a check of another module's skills`;
    const read = check.expected.safeParse(expected);
    return read.success ? null : `${name} cannot read what it is told: ${read.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`;
}

/** Run a check that {@link answerCheckRefusal} let pass, on the answer to this input. */
export function runAnswerCheck({ name, expected }: AskedAnswerCheck, answer: string, input: string): AnswerCheckVerdict {
    const check = checkNamed(name);
    // Never a pass by silence, whoever calls.
    if (!check) return { faults: [`there is no answer check called ${name}`], guard: null };
    const { faults, proposal } = check.run(answer, check.expected.parse(expected), input);
    if (proposal === undefined) return { faults, guard: null };
    const { verdict, ruleIds } = guardAgentProposal({ kind: 'MODULE', payload: proposal });
    return { faults: verdict === 'QUARANTINED' ? [...faults, `the content guard would quarantine it (${ruleIds.join(', ')})`] : faults, guard: { verdict, ruleIds } };
}
