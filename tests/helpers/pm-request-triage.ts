/**
 * The question about a request in a test (Islestone module 7.2b): a record as a
 * model that got every case right would leave, so that the question opens with
 * its real text and its real evaluation set, and the ids a message gave its
 * facts, for a scripted model to name. No model is asked, and the record the
 * repository holds is not read: the answers here are written by hand.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { skillDirectory } from '@/lib/agentic/flue/skills';
import { SkillEvaluationSetSchema } from '@/lib/agentic/flue/skills/evaluation-record';
import { REQUEST_TRIAGE } from '@/lib/modules/pm/questions/request-triage';
import { readQuestion, type WrittenClaim } from '@/lib/modules/question-message';

import { claimsJson, type SentToTheModel } from './module-question-fixture';
import { moduleSkillDirectory } from './module-skill-fixture';

const PART = { project: 'PROJECT', type: 'TYPE', label: 'LABELS', priority: 'PRIORITY' } as const;
type Kind = keyof typeof PART;

/** Read from the repository before any directory is stood in for it. */
const shippedSet = () => SkillEvaluationSetSchema.parse(JSON.parse(fs.readFileSync(path.join(skillDirectory(REQUEST_TRIAGE.name), 'evaluation-set.json'), 'utf8')));

/** One right answer to each case: every choice it asks for, and as many it allows as it takes to say enough. */
export function soundAnswers(): Array<{ caseId: string; answer: string }> {
    return shippedSet().cases.map(({ id, input, expect }) => {
        const facts = readQuestion(input)!;
        const named = (list: readonly string[]) => new Set(list.map((text) => text.replaceAll('"', '')));
        const [asked, ruledOut] = [named(expect.mustInclude), named(expect.mustNotInclude)];
        const [fewest] = (expect.check!.expected as { claims: [number, number] }).claims;
        const chosen = facts.filter((f) => asked.has(f.ref));
        for (const f of facts) {
            const { choice, team } = f.values;
            if (chosen.length >= fewest) break;
            if (choice && !team && !ruledOut.has(f.ref) && !chosen.some((c) => c.values.choice === choice)) chosen.push(f);
        }
        const text = input.startsWith('Write in Bulgarian') ? 'Това се вижда от заявката.' : 'The request says so.';
        return { caseId: id, answer: claimsJson(...chosen.map((f) => ({ part: PART[f.values.choice as Kind], text, facts: ['f1', f.ref] }))) };
    });
}

/** Open the question as a passing record would, until `restore`; `close` is the repository as it is. */
export function openRequestTriage() {
    const answers = soundAnswers();
    const skills = moduleSkillDirectory();
    const open = () => skills.ship(REQUEST_TRIAGE.name, answers);
    open();
    return { open, close: () => skills.ship(REQUEST_TRIAGE.name), restore: () => skills.restore() };
}

export const factsSent = (sent: SentToTheModel) => readQuestion(sent.body.messages[0]!.content)!;

/** The claim a model would write for this choice: the request's first fact, or the first whose text holds `because`, and the choice. */
export function choose(sent: SentToTheModel, kind: Kind, name: string, { why = 'The request says so.', because = '' } = {}): WrittenClaim {
    const facts = factsSent(sent);
    const choice = facts.find((f) => f.values.choice === kind && f.values.name === name);
    const rests = facts.find((f) => !f.values.choice && Object.values(f.values).some((v) => v.includes(because)));
    if (!choice || !rests) throw new Error(`The message offers no ${kind} "${name}", or no fact says "${because}".`);
    return { part: PART[kind], text: why, facts: [rests.ref, choice.ref] };
}
