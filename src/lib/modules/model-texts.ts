/**
 * A module's own texts for a model, and what vouches for each (Islestone module
 * 6.6b; U25).
 *
 * Beside its skills a module has texts that a model reads and trusts: the agent
 * templates of the builder, what the assistant is told about it, what an agent is
 * told that was handed a piece of its work. They keep the skills' one standard
 * (`docs/agent-skill-standard.md`, "A module's other texts"): a set of cases for
 * the exact text, the answers a named model gave, and the skills' own gate, which
 * counts them again. Only the place differs:
 *
 *   src/lib/modules/<m>/texts/<m>-<name>/evaluation-set.json      written by hand
 *   src/lib/modules/<m>/texts/<m>-<name>/evaluation-record.json   made by the
 *                                          recorder alone (`npm run skills:evaluate`)
 *
 * The text itself stays where it is used and is handed to the gate, so there is
 * no second copy of it. Which texts there are, and how a model is asked with
 * each, is `scripts/module-text-evaluation.ts`.
 *
 * WHAT CLOSES. A template is left out of the builder: nobody loses anything, an
 * agent made from it earlier keeps its own approved text. The assistant's rules
 * and a handed-over run are never closed while people work, since without them
 * there is no assistant and no hand-over: for those two the pull request that
 * leaves them without a passing record fails
 * (`tests/unit/agentic/module-text-evaluation.test.ts`), so none is deployed.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { agentFlueModel } from '@/lib/agentic/flue/model-selection';
import { isRevisionOf } from '@/lib/agentic/flue/skills/evaluation-record';
import { checkSkillMountable, EVALUATION_RECORD_FILE, type MountVerdict } from '@/lib/agentic/flue/skills/mount-gate';
import { toolRunnerModelFor } from '@/lib/agentic/tool-runner/client';

import { moduleOfSkill } from './agent-skills';
import { BUILDER_VERSION_DEFAULTS } from './agent-template-types';
import type { GrantedModuleId } from './gate';

/** A text by the name its set and record have, which begins with its module's (`moduleOfSkill`), as a skill's does. */
export interface ModelText {
    readonly name: string;
    /** Every fixed word of it a model may read; the set and the record are for exactly this. */
    readonly text: string;
}

/**
 * Where a module's sets and records are. Each path is written out, because
 * `tests/guardrails/catalogue-reaches-production.test.ts` derives from these lines
 * what the runtime image has to carry.
 */
export const MODEL_TEXT_DIRECTORIES: Readonly<Partial<Record<GrantedModuleId, string>>> = {
    CRM: path.join(process.cwd(), 'src/lib/modules/crm/texts'),
    ERP: path.join(process.cwd(), 'src/lib/modules/erp/texts'),
    PM: path.join(process.cwd(), 'src/lib/modules/pm/texts'),
};

export const MODEL_TEXT_SET_FILE = 'evaluation-set.json';

/**
 * The texts that were in use before any of them was asked of a model (6.6b), with
 * what each still waits for. Closing them on the day the gate came would have taken
 * from people what they use, so they stay open, by name and in plain sight.
 *
 * The list only gets shorter. A text leaves it in the pull request that commits
 * its passing record, and from then on it is held like every other; a text that
 * is not on it (a new one, or one not yet offered to anybody) starts out held.
 */
export const TEXTS_WAITING_FOR_A_RECORD: Readonly<Record<string, string>> = {
    'crm-agent-pipeline-review': 'an evaluation set, which CRM has not written, and its record',
    'crm-agent-sales-brief': 'an evaluation set, which CRM has not written, and its record',
    'erp-agent-bank-matching': 'an evaluation set, which ERP has not written, and its record',
};

/** What the gate reads of a text: a skill without a document. A text has no version of its own, its hash says which one it is. */
export function modelTextSubject({ name, text }: ModelText) {
    return { name, description: '', instructions: text, license: 'proprietary', metadata: { version: '1', evaluation: MODEL_TEXT_SET_FILE } };
}

/** The directory of a text's set and record, or null where its module keeps none. */
export function modelTextDirectory(name: string): string | null {
    const owner = moduleOfSkill(name);
    const dir = owner === null ? undefined : MODEL_TEXT_DIRECTORIES[owner];
    return dir === undefined ? null : path.join(dir, name);
}

/** The skills' own gate on a text: a passing record for its exact words, of `forModel` where one is named, or why there is none. */
export function modelTextVerdict(text: ModelText, forModel?: string): MountVerdict {
    const dir = modelTextDirectory(text.name);
    // A module may have written sets for some of its texts and not for this one.
    if (dir === null || !fs.existsSync(path.join(dir, MODEL_TEXT_SET_FILE))) return { ok: false, reason: 'NOT_EVALUATED', detail: 'its module has written no evaluation set' };
    return checkSkillMountable(modelTextSubject(text), dir, forModel);
}

/** The two kinds of text that are never closed while people work (above), by the end of their names, and the model each is read by here. */
const NEVER_CLOSED: ReadonlyArray<readonly [suffix: string, model: () => string]> = [
    ['-assistant-rules', agentFlueModel],
    ['-handed-over-run', () => toolRunnerModelFor(BUILDER_VERSION_DEFAULTS.modelTier)],
];

/**
 * The never closed texts whose record is of another model than the one this
 * deployment reads them with. A pull request that leaves one without a record
 * fails; a changed setting (`AGENT_FLUE_MODEL`, `AGENT_TOOL_RUNNER_MODEL_BALANCED`)
 * goes past every pull request, so the start says it (`records-of-another-model.ts`).
 */
export function openTextsOfAnotherModel(): Array<{ readonly name: string; readonly model: string }> {
    return [...new Set(Object.values(MODEL_TEXT_DIRECTORIES))].flatMap((dir) =>
        fs.readdirSync(dir).flatMap((name) => {
            const model = NEVER_CLOSED.find(([suffix]) => name.endsWith(suffix))?.[1]();
            const file = path.join(dir, name, EVALUATION_RECORD_FILE);
            if (model === undefined || !fs.existsSync(file)) return [];
            const { revision } = (JSON.parse(fs.readFileSync(file, 'utf8')) as { model: { revision: string } }).model;
            return isRevisionOf(revision, model) ? [] : [{ name, model }];
        }),
    );
}

/** May the builder offer this template's text: the model an agent made from it starts on has passed it, or it waits on the list above? */
export function modelTextOffered(text: ModelText): boolean {
    return Object.hasOwn(TEXTS_WAITING_FOR_A_RECORD, text.name) || modelTextVerdict(text, toolRunnerModelFor(BUILDER_VERSION_DEFAULTS.modelTier)).ok;
}

/** A template's text, by its name in kebab case: `PM:projectStatus` is `pm-agent-project-status`. */
export function templateModelText(module: GrantedModuleId, template: { readonly name: string; readonly instructions: string }): ModelText {
    return { name: `${module.toLowerCase()}-agent-${template.name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, text: template.instructions };
}
