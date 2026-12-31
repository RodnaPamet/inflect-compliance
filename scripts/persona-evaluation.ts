/**
 * The agent personas as the skill evaluation's subjects (agent personas, Step 5;
 * `docs/agent-personas.md`). Same format, same grader, same recorder
 * (`scripts/skills-evaluate.ts --personas`); only where the files live differs.
 *
 *   evals/personas/sets/<key>.json      authored: the cases, tied to the
 *                                       persona's version and instructions
 *   evals/personas/records/<key>.json   the set plus one model revision's
 *                                       answers, made by the recorder alone
 *
 * Each case hands the model the results its tools would have returned, so it
 * measures what the persona does with them and never which tool it calls. What a
 * persona may CALL does not rest on a model's behaviour at all:
 * `tests/integration/agent-persona-red-team.test.ts` holds that.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { EvaluationSubject } from '../src/lib/agentic/flue/skills/evaluation-record';
import type { AgentPersona } from '../src/lib/agentic/personas';
import { systemBlocksFor } from '../src/lib/agentic/tool-runner/params';
import type { WorkflowDefinition } from '../src/lib/agentic/workflow-types';

const DIR = path.join(process.cwd(), 'evals', 'personas');

export const personaSetPath = (key: string): string => path.join(DIR, 'sets', `${key}.json`);
export const personaRecordPath = (key: string): string => path.join(DIR, 'records', `${key}.json`);

export function personaSubject(p: AgentPersona): EvaluationSubject {
    return { name: p.key, instructions: p.instructions, metadata: { version: String(p.version) } };
}

export function readPersonaSet(key: string): unknown {
    return JSON.parse(fs.readFileSync(personaSetPath(key), 'utf-8')) as unknown;
}

/**
 * The preamble and the persona's instructions, shaped by the engine's own
 * function. A run also sends the catalogue of the skills it mounts; that is left
 * out here, because it tells the model to call `activate_skill` and an
 * evaluation offers no tools.
 */
export function personaSystemPrompt(p: AgentPersona): string {
    return operatorSystemPrompt(p.instructions);
}

/** The same for any agent's instructions (`module-text-evaluation.ts`). */
export function operatorSystemPrompt(instructions: string): string {
    const blocks = systemBlocksFor({ profile: { instructions } } as unknown as WorkflowDefinition);
    return typeof blocks === 'string' ? blocks : (blocks ?? []).map((b) => b.text).join('\n');
}
