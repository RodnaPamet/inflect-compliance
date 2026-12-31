/**
 * The modules' own texts for a model as the skill evaluation's subjects (Islestone
 * module 6.6b; `src/lib/modules/model-texts.ts`). Same format, same grader, same
 * recorder and same gate as the skills (`scripts/skills-evaluate.ts --texts`):
 *
 *   - each agent template a module ships (`<module>-agent-<name>`);
 *   - what the in-product assistant is told about a module (`<module>-assistant-rules`);
 *   - what an agent is told that was handed a work item (`pm-handed-over-run`).
 *
 * A case hands the model what its tools would have returned, as a persona's does
 * (`persona-evaluation.ts`): it measures what the text makes of them, and never
 * which tool is called. What an agent may do at all rests on no model
 * (`tests/integration/pm-agent-red-team.test.ts`).
 *
 * Each text is asked in the very place it has in the product, by the product's own
 * functions, on the model and at the effort its runs use.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { assistantSystemPrompt } from '../src/app-layer/ai/assistant/system-prompt';
import { loadSkill } from '../src/lib/agentic/flue/skills';
import { skillContentHash } from '../src/lib/agentic/flue/skills/evaluation-record';
import { EVALUATION_RECORD_FILE } from '../src/lib/agentic/flue/skills/mount-gate';
import { activatedSkillText } from '../src/lib/agentic/flue/skills/skill-pins';
import { toolRunnerModelFor } from '../src/lib/agentic/tool-runner/client';
import { AGENT_FLUE_MODEL_DEFAULT } from '../src/lib/ai/model-defaults';
import { BUILDER_VERSION_DEFAULTS } from '../src/lib/modules/agent-template-types';
import { moduleAgentTemplates } from '../src/lib/modules/agent-templates';
import { MODULE_ASSISTANTS } from '../src/lib/modules/assistant';
import type { ModuleAssistant } from '../src/lib/modules/assistant-types';
import { GRANTED_MODULES, type GrantedModuleId } from '../src/lib/modules/gate';
import { modelTextDirectory, MODEL_TEXT_SET_FILE, templateModelText, type ModelText } from '../src/lib/modules/model-texts';
import { moduleRail } from '../src/lib/modules/navigation';
import { composeRunText, CUT_MARK, type RunTextEntry } from '../src/lib/pm/delegate/run-text';
import { operatorSystemPrompt } from './persona-evaluation';

/** A text with how a model is asked with it. */
export interface AskedModelText extends ModelText {
    readonly system: string;
    readonly model: string;
    /** Null where the product sends no thinking configuration and leaves the model its own. */
    readonly effort: string | null;
}

/** What an agent of the builder runs on. */
const BUILT_AGENT = { model: toolRunnerModelFor(BUILDER_VERSION_DEFAULTS.modelTier), effort: BUILDER_VERSION_DEFAULTS.effort } as const;

/** A run that mounts skills reads one by calling for it; nothing can be called here, so what the call returns stands behind the instructions. */
const withSkills = (instructions: string, skillNames: readonly string[]): string =>
    [
        operatorSystemPrompt(instructions),
        ...skillNames.map(loadSkill).map((s) => activatedSkillText(s, { name: s.name, version: s.metadata.version ?? '', contentHash: skillContentHash(s.instructions) })),
    ].join('\n\n');

/** The member who asks in the assistant's cases. */
export const ASKER = 'mem_ana';
/** The day it is in them. */
const CASES_TODAY = '2026-05-12';

/** What a person with every key is told, while every tool is offered: the most a turn can say of the module. */
function assistantText(module: GrantedModuleId, assistant: ModuleAssistant): AskedModelText {
    const yes = () => true;
    const scope = { compliance: true, modules: [{ module, assistant }], routes: moduleRail(module).map((e) => `/${e.href}`), holds: yes, offers: yes, tenantSlug: undefined, ...(assistant.needsToday ? { today: CASES_TODAY } : {}) };
    return {
        name: `${module.toLowerCase()}-assistant-rules`,
        // Beside the compliance product and without it: a few lines differ, and each is part of the text.
        text: [assistant.field, assistant.subject, ...[true, false].map((beside) => assistant.guidance(ASKER, beside, yes, yes).join('\n'))].join('\n\n'),
        system: assistantSystemPrompt(null, ['MODULE'], false, scope, ASKER),
        model: process.env.AGENT_FLUE_MODEL || AGENT_FLUE_MODEL_DEFAULT,
        effort: null,
    };
}

/** Any agent may be handed an item, so the one in these cases has instructions that say next to nothing. */
const HANDED_TO = 'You help the team with the work items you are handed.';
const KINDS = ['PROMPT', 'THOUGHT', 'ACTION', 'QUESTION', 'RESPONSE', 'ERROR'] as const satisfies readonly RunTextEntry['kind'][];

/** Every fixed word of a handed-over run's one message: with and without somebody's, and with something left out. */
const RUN_TEXT = [
    composeRunText({ itemKey: 'KEY-1', message: null, earlier: KINDS.map((kind) => ({ kind, text: '…' })), more: true }),
    composeRunText({ itemKey: 'KEY-1', message: '…', earlier: [] }),
    CUT_MARK,
].join('\n\n');

/** Every text of every module, one nobody has written a set for too. */
export function moduleModelTexts(): AskedModelText[] {
    return [
        ...moduleAgentTemplates().map((t) => ({ ...templateModelText(t.module, t), system: withSkills(t.instructions, t.skillNames ?? []), ...BUILT_AGENT })),
        ...GRANTED_MODULES.flatMap((m) => (MODULE_ASSISTANTS[m] === null ? [] : [assistantText(m, MODULE_ASSISTANTS[m])])),
        // The message is the text here: each case's input begins with it, as `composeRunText` writes it.
        { name: 'pm-handed-over-run', text: RUN_TEXT, system: operatorSystemPrompt(HANDED_TO), ...BUILT_AGENT },
    ];
}

const fileOf = (name: string, file: string): string | null => {
    const dir = modelTextDirectory(name);
    return dir === null ? null : path.join(dir, file);
};
/** The text's set, or null where none is written: a module's directory may hold sets for some of its texts and not for others. */
export const modelTextSetPath = (name: string): string | null => {
    const file = fileOf(name, MODEL_TEXT_SET_FILE);
    return file !== null && fs.existsSync(file) ? file : null;
};
export const modelTextRecordPath = (name: string): string | null => fileOf(name, EVALUATION_RECORD_FILE);
