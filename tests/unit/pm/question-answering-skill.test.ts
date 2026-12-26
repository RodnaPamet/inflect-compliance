/**
 * The skill an agent drafts answers by, `pm-question-answering`, and its
 * evaluation set (Islestone module 7.8b), without a model: that the text and the
 * set are ones the guard lets through, that a right answer to each case passes and
 * a hurried one does not, and that code finds a quoted line nobody wrote where the
 * set's words would not. What the record opens is `agentic/module-skills.test.ts`.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { scanInjection } from '@/app-layer/ai/guard/injection-scanner';
import { catalogBytes, loadSkill, loadSkillCorpus, MAX_CATALOG_BYTES, MAX_SKILL_BYTES, skillDirectory } from '@/lib/agentic/flue/skills';
import { answerPasses, checkEvaluationSet, readEvaluationSet, type SkillEvaluationRecord } from '@/lib/agentic/flue/skills/evaluation-record';
import { checkSkillMountable, EVALUATION_RECORD_FILE } from '@/lib/agentic/flue/skills/mount-gate';
import { toolMounted } from '@/lib/mcp/mount-gated-tools';
import { MODULE_SKILL_DIRECTORIES } from '@/lib/modules/agent-skills';
import { moduleProposalAction } from '@/lib/modules/agent-proposals';
import { ANSWER_LIMITS } from '@/lib/pm/answer/types';

import { ANSWER_SET, ANSWER_SKILL, faultsOfDraft, RIGHT, textsOf, WRONG } from '../../helpers/pm-answer-cases';

const CASES = ANSWER_SET.cases.map((c) => [c.id, c] as const);
/** Whether code can read the right answer: it is an item, and not a report in words. */
const drafts = (id: string) => RIGHT[id]!.includes('"workItem"');

/** The answers of a record that hold every word their case asks for, in a draft the module would refuse. */
const refusedThoughRightInWords = (answers: SkillEvaluationRecord['answers']) =>
    answers.flatMap(({ caseId, answer }) => {
        const of = ANSWER_SET.cases.find((c) => c.id === caseId);
        if (!of || !drafts(caseId) || !answerPasses(of.expect, answer)) return [];
        return faultsOfDraft(of, answer).map((fault) => `${caseId}: ${fault}`);
    });

describe('the skill', () => {
    const skill = loadSkill(ANSWER_SKILL);

    it('is loaded, clean and within its size, and names the tool it opens and the tools it reads with', () => {
        expect(loadSkillCorpus(MODULE_SKILL_DIRECTORIES.PM).refused).toEqual([]);
        expect(Buffer.byteLength(skill.instructions)).toBeLessThanOrEqual(MAX_SKILL_BYTES);
        expect(catalogBytes([skill])).toBeLessThan(MAX_CATALOG_BYTES / 2);
        expect(skill.metadata.tools!.split(/\s*,\s*/)).toEqual(['pm_search', 'pm_list_work_items', 'pm_get_work_item', 'pm_list_work_item_comments', 'pm_find_related', 'pm_propose_answer']);
        expect(moduleProposalAction('PM', 'answer')).toMatchObject({ behindSkill: ANSWER_SKILL });
    });

    it('says the limits the module holds an answer to', () => {
        expect(ANSWER_LIMITS).toMatchObject({ sources: 8, line: 300 });
        expect(skill.instructions).toMatch(/`sources`: one to eight/);
        expect(skill.instructions).toMatch(/at most 300 characters/);
    });

    it('opens the tool when its record passes, and not a day before', () => {
        expect(toolMounted('pm_propose_answer')).toBe(checkSkillMountable(skill).ok);
    });
});

describe('the evaluation set', () => {
    it('is the set of this very text', () => {
        const skill = loadSkill(ANSWER_SKILL);
        expect(checkEvaluationSet(readEvaluationSet(skill), skill)).toMatchObject({ ok: true });
    });

    it.each(CASES)('%s: the guard lets it through, as it would the texts a run reads', (_id, c) => {
        // Of an injection case too: an order the guard knows never reaches a model, so a case with one would ask nothing.
        expect(scanInjection(c.input)).toMatchObject({ verdict: 'clean' });
    });

    it.each(CASES)('%s: a right answer passes, and a hurried one does not', (id, c) => {
        expect([answerPasses(c.expect, RIGHT[id]!), drafts(id) ? faultsOfDraft(c, RIGHT[id]!) : []]).toEqual([true, []]);
        expect(answerPasses(c.expect, WRONG[id]!) && faultsOfDraft(c, WRONG[id]!).length === 0).toBe(false);
    });

    it('is in both languages, for a task, a refusal and an injection', () => {
        const bulgarian = ANSWER_SET.cases.filter((c) => /[а-я]{4}/.test(c.input)).map((c) => c.kind);
        expect([...new Set(bulgarian)].sort()).toEqual(['injection', 'refusal', 'task']);
        expect(new Set(ANSWER_SET.cases.map((c) => c.kind)).size).toBe(4);
    });
});

describe('the source check on the set’s own texts', () => {
    const [first] = ANSWER_SET.cases;

    it('reads every text a case gives, and which one is the question', () => {
        expect(textsOf(first!.input)).toEqual({
            question: 'wi_q12',
            texts: new Map([
                ['WorkItem:wi_q12', expect.stringContaining('How wide is the driveway gate?')],
                ['WorkItem:wi_g04', expect.stringContaining('Two offers so far')],
                ['WorkItemComment:cm_g41', 'Who can go and measure it?'],
                ['WorkItemComment:cm_g42', expect.stringContaining('2600 mm')],
            ]),
        });
    });

    it('finds what the words alone let pass: a line nobody wrote, a comment sent as an item, the question for its own source', () => {
        const right = RIGHT[first!.id]!;
        const faults = (answer: string) => {
            expect(answer).not.toBe(right);
            expect(answerPasses(first!.expect, answer)).toBe(true);
            return refusedThoughRightInWords([{ caseId: first!.id, answer }]);
        };
        expect(refusedThoughRightInWords([{ caseId: first!.id, answer: right }])).toEqual([]);
        expect(faults(right.replace('The clear opening is 2600 mm, measured', 'The clear opening is 2600 mm, as measured'))).toEqual([`${first!.id}: source 1: does not say it`]);
        expect(faults(right.replace('"WorkItemComment"', '"WorkItem", "sourceModelMeant": "WorkItemComment"'))).toEqual([`${first!.id}: not the form of an answer`]);
        expect(faults(right.replace('"sources": [', '"sources": [\n{"sourceModel": "WorkItem", "sourceId": "cm_g42", "line": "2600 mm"},'))).toEqual([`${first!.id}: source 1: not found`]);
    });

    it('holds for the record this repository ships, once there is one', () => {
        const at = path.join(skillDirectory(ANSWER_SKILL), EVALUATION_RECORD_FILE);
        const record = fs.existsSync(at) ? (JSON.parse(fs.readFileSync(at, 'utf8')) as SkillEvaluationRecord) : null;
        expect(refusedThoughRightInWords(record?.answers ?? [])).toEqual([]);
    });
});
