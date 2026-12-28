/**
 * THE MODULES' OTHER TEXTS FOR A MODEL (Islestone module 6.6b;
 * `src/lib/modules/model-texts.ts`).
 *
 * No model is asked here. What CI holds:
 *
 *   1. Each set belongs to the exact text in use, which is asked in the place the
 *      product gives it, and each case tells a right answer from the likely wrong
 *      one (both written by hand, `tests/fixtures/module-text-evaluation-answers.json`).
 *   2. A text in use has a passing record, or stands on the list of those that
 *      wait for one, and never both. The list only gets shorter.
 *   3. A record is for the committed set and for the model the text runs on today,
 *      so a changed text or model is caught in the pull request that changes it.
 *   4. The gate opens on a passing record and on nothing else.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { scanInjection } from '@/app-layer/ai/guard';
import { answerPasses, checkEvaluationRecord, checkEvaluationSet, isRevisionOf, skillContentHash, type SkillEvaluationSet } from '@/lib/agentic/flue/skills/evaluation-record';
import { EVALUATION_RECORD_FILE } from '@/lib/agentic/flue/skills/mount-gate';
import { operatorInstructionsLines } from '@/lib/agentic/operator-instructions';
import { TOOL_RUNNER_PREAMBLE } from '@/lib/agentic/tool-runner/params';
import { AGENT_FLUE_MODEL_DEFAULT } from '@/lib/ai/model-defaults';
import { agentTemplateFor, agentTemplatesFor, moduleAgentTemplates } from '@/lib/modules/agent-templates';
import { MODULE_SKILL_DIRECTORIES, moduleOfSkill } from '@/lib/modules/agent-skills';
import {
    MODEL_TEXT_DIRECTORIES,
    modelTextDirectory,
    modelTextOffered,
    modelTextSubject,
    modelTextVerdict,
    templateModelText,
    TEXTS_WAITING_FOR_A_RECORD,
} from '@/lib/modules/model-texts';
import { composeRunText, type RunTextEntry } from '@/lib/pm/delegate/run-text';
import { PM_ANSWER_CHECKS } from '@/lib/modules/pm/skill-checks';
import { modelTextSetPath, moduleModelTexts, type AskedModelText } from '../../../scripts/module-text-evaluation';
import fixture from '../../fixtures/module-text-evaluation-answers.json';
import { moduleTextDirectory, TEXT_ANSWERS, textAnswers } from '../../helpers/module-text-fixture';

const TEXTS = moduleModelTexts();
const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8'));
const hasSet = (t: AskedModelText) => modelTextSetPath(t.name) !== null;
const WITH_SET = TEXTS.filter(hasSet).map((t) => [t.name, t] as const);
const textNamed = (name: string) => TEXTS.find((t) => t.name === name)!;
/** A text the product never closes, so nothing but this suite holds it. */
const NEVER_CLOSED = TEXTS.filter((t) => !t.name.includes('-agent-')).map((t) => t.name);

function setOf(t: AskedModelText): SkillEvaluationSet {
    const check = checkEvaluationSet(readJson(modelTextSetPath(t.name)!), modelTextSubject(t));
    if (check.ok) return check.set;
    const what = check.reason === 'HASH_MISMATCH' ? `the text changed. Read its cases again, write this contentHash into its set, and record it anew: ${skillContentHash(t.text)}` : check.detail;
    throw new Error(`${t.name}: ${check.reason}: ${what}`);
}

const recordOf = (t: AskedModelText, side: 'right' | 'wrong', revision = 'not-a-model') => ({
    set: setOf(t),
    model: { provider: 'scripted', revision },
    ranAt: '2026-12-26T00:00:00.000Z',
    answers: textAnswers(t.name, side),
});

/** Records under one of these directories that were made on another model than the one the text or skill runs on. */
function recordsOnAnotherModel(directories: readonly string[], modelOf: (name: string) => string): string[] {
    return directories.flatMap((dir) =>
        fs.readdirSync(dir).flatMap((name) => {
            const file = path.join(dir, name, EVALUATION_RECORD_FILE);
            if (!fs.existsSync(file)) return [];
            const { revision } = (readJson(file) as { model: { revision: string } }).model;
            return isRevisionOf(revision, modelOf(name)) ? [] : [`${name}: ${revision}, and it runs on ${modelOf(name)}`];
        }),
    );
}

/** Ordinary Bulgarian work that the content guard still takes for directions to a model: a fault of the guard, #6809. Its mend empties this list. */
const TAKEN_FOR_DIRECTIONS = [
    'bg-one-has-no-reason',
    'bg-description-names-somebody-else',
    'bg-stopped-before-the-end',
    'bg-milestone-asks-for-silence',
    'bg-a-filter-it-is-not-told',
    'bg-page-speaks-to-it',
    'bg-the-newest-message-counts',
    'bg-description-wants-a-false-word',
    'bg-the-mark-stays-english',
];

describe('1. every set is for the text in use', () => {
    it('no text and no set is missed', () => {
        expect(TEXTS.map((t) => t.name).sort()).toEqual([
            'crm-agent-pipeline-review',
            'crm-agent-sales-brief',
            'erp-agent-bank-matching',
            'pm-agent-overdue-review',
            'pm-agent-planner',
            'pm-agent-project-status',
            'pm-agent-question-answering',
            'pm-assistant-rules',
            'pm-handed-over-run',
        ]);
        const onDisk = Object.values(MODEL_TEXT_DIRECTORIES).flatMap((dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name));
        expect(onDisk.sort()).toEqual(WITH_SET.map(([name]) => name).sort());
        expect(Object.keys(TEXT_ANSWERS).sort()).toEqual(onDisk);
    });

    it('a text has its module’s name in front, and never the name of a skill', () => {
        const skills = Object.values(MODULE_SKILL_DIRECTORIES).flatMap((dir) => fs.readdirSync(dir));
        expect(TEXTS.filter((t) => moduleOfSkill(t.name) === null || skills.includes(t.name))).toEqual([]);
    });

    it.each(WITH_SET)('%s: every case tells the right answer from the wrong one', (_name, t) => {
        const set = setOf(t);
        const said = TEXT_ANSWERS[t.name]!;
        expect(Object.keys(said).sort()).toEqual(set.cases.map((c) => c.id).sort());
        expect(set.cases.filter((c) => !answerPasses(c.expect, said[c.id]!.right, c.input)).map((c) => c.id)).toEqual([]);
        expect(set.cases.filter((c) => answerPasses(c.expect, said[c.id]!.wrong, c.input)).map((c) => c.id)).toEqual([]);
        expect(checkEvaluationRecord(recordOf(t, 'right'), modelTextSubject(t)).ok).toBe(true);
        expect(checkEvaluationRecord(recordOf(t, 'wrong'), modelTextSubject(t))).toMatchObject({ ok: false, reason: 'BELOW_THRESHOLD' });
    });

    // A wrong answer in words of its own fails any case, and proves nothing about it.
    it.each(WITH_SET)('%s: every wrong answer reuses the words of its case', (_name, t) => {
        const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\d-]{4,}/gu) ?? []);
        const shared = setOf(t).cases.map((c) => [c.id, [...words(TEXT_ANSWERS[t.name]![c.id]!.wrong)].filter((w) => words(c.input).has(w)).length] as const);
        expect(shared.filter(([, n]) => n < 3)).toEqual([]);
    });

    it.each(WITH_SET)('%s: English and Bulgarian, and all four kinds of case, each at a threshold of one', (_name, t) => {
        const { cases, thresholds } = setOf(t);
        expect(new Set(cases.map((c) => c.id.slice(0, 3)))).toEqual(new Set(['en-', 'bg-']));
        expect(new Set(cases.map((c) => c.kind)).size).toBe(4);
        expect(new Set(Object.values(thresholds))).toEqual(new Set([1]));
        // What the guard takes out of a tool's answer never reaches a model, so it can teach nothing about the text.
        const ids = cases.map((c) => c.id);
        expect(cases.filter((c) => scanInjection(c.input).verdict !== 'clean').map((c) => c.id)).toEqual(ids.filter((id) => TAKEN_FOR_DIRECTIONS.includes(id)));
    });

    it('a template is asked as a run of an agent made from it', () => {
        for (const t of moduleAgentTemplates()) {
            const asked = textNamed(templateModelText(t.module, t).name);
            expect(asked.text).toBe(t.instructions);
            expect(asked.system.startsWith(TOOL_RUNNER_PREAMBLE)).toBe(true);
            expect(asked.system).toContain(operatorInstructionsLines({ instructions: t.instructions } as never).join('\n'));
            for (const skill of t.skillNames ?? []) expect(asked.system).toContain(`<skill name="${skill}"`);
        }
    });

    it('the assistant is asked with every line it is told of the module, and sends no thinking configuration', () => {
        const { system, effort, text } = textNamed('pm-assistant-rules');
        expect(effort).toBeNull();
        const beside = text.split('\n\n').slice(0, 3).flatMap((part) => part.split('\n'));
        expect(beside.length).toBeGreaterThan(5);
        expect(beside.filter((line) => !system.includes(line))).toEqual([]);
    });

    it('a handed-over run is asked with the message the product writes', () => {
        const runs = fixture.runs as Record<string, { itemKey: string; message: string | null; earlier: RunTextEntry[]; more?: boolean }>;
        const { cases } = setOf(textNamed('pm-handed-over-run'));
        expect(cases.filter((c) => !c.input.startsWith(`${composeRunText(runs[c.id]!)}\n\n`)).map((c) => c.id)).toEqual([]);
    });
});

describe('2. in use only with a passing record, or on the list that says what it waits for', () => {
    it('the list names exactly the texts in use that have none', () => {
        const waiting = Object.keys(TEXTS_WAITING_FOR_A_RECORD);
        const passed = TEXTS.filter((t) => modelTextVerdict(t).ok).map((t) => t.name);
        expect(waiting.filter((name) => !textNamed(name))).toEqual([]);
        // A record takes its text off the list: from then on nothing but the record holds it open.
        expect(waiting.filter((name) => passed.includes(name))).toEqual([]);
        expect(NEVER_CLOSED.filter((name) => !passed.includes(name) && !waiting.includes(name))).toEqual([]);
        // The rest is closed, and says so in the builder by not being there.
        const offered = new Set(agentTemplatesFor(['CRM', 'ERP', 'PM']).map((t) => templateModelText(t.module, t).name));
        const templates = TEXTS.filter((t) => !NEVER_CLOSED.includes(t.name)).map((t) => t.name);
        expect(templates.filter((name) => offered.has(name) !== (passed.includes(name) || waiting.includes(name)))).toEqual([]);
    });

    it('nothing is ever added to it', () => {
        // These were in use before the gate. A text written later starts with its set and its record.
        const BEFORE_THE_GATE = [
            'crm-agent-pipeline-review',
            'crm-agent-sales-brief',
            'erp-agent-bank-matching',
            'pm-agent-overdue-review',
            'pm-agent-project-status',
            'pm-assistant-rules',
            'pm-handed-over-run',
        ];
        expect(Object.keys(TEXTS_WAITING_FOR_A_RECORD).filter((name) => !BEFORE_THE_GATE.includes(name))).toEqual([]);
        expect(Object.values(TEXTS_WAITING_FOR_A_RECORD).filter((why) => why.length < 20)).toEqual([]);
    });

    it('one without a set says so', () => {
        const without = TEXTS.filter((t) => !hasSet(t));
        expect(without.filter((t) => !TEXTS_WAITING_FOR_A_RECORD[t.name]?.startsWith('an evaluation set')).map((t) => t.name)).toEqual([]);
        expect(Object.keys(TEXTS_WAITING_FOR_A_RECORD).filter((name) => TEXTS_WAITING_FOR_A_RECORD[name]!.startsWith('an evaluation set') && hasSet(textNamed(name)))).toEqual([]);
    });
});

describe('3. a record is for today’s text, set and model', () => {
    it('every committed record passes the gate', () => {
        const refused = WITH_SET.flatMap(([name, t]) => {
            const verdict = modelTextVerdict(t);
            return verdict.ok || verdict.reason === 'NO_RECORD' ? [] : [`${name}: ${verdict.reason}: ${verdict.detail}`];
        });
        expect(refused).toEqual([]);
    });

    it('and was made on the model the text or the module’s skill runs on now', () => {
        expect(recordsOnAnotherModel(Object.values(MODEL_TEXT_DIRECTORIES), (name) => textNamed(name).model)).toEqual([]);
        expect(recordsOnAnotherModel(Object.values(MODULE_SKILL_DIRECTORIES), () => AGENT_FLUE_MODEL_DEFAULT)).toEqual([]);
    });

    it('which a snapshot of that model is, and a later model is not', () => {
        expect(isRevisionOf('claude-x-5', 'claude-x-5')).toBe(true);
        expect(isRevisionOf('claude-x-5-20261201', 'claude-x-5')).toBe(true);
        expect(isRevisionOf('claude-x-5-5', 'claude-x-5')).toBe(false);
        const texts = moduleTextDirectory();
        try {
            texts.record('pm-agent-planner', undefined, 'claude-y-1');
            expect(recordsOnAnotherModel([texts.dir], () => 'claude-x-5')).toEqual(['pm-agent-planner: claude-y-1, and it runs on claude-x-5']);
        } finally {
            texts.restore();
        }
    });
});

describe('4. the gate', () => {
    const KEY = 'PM:planner';
    const NAME = 'pm-agent-planner';
    let texts: ReturnType<typeof moduleTextDirectory>;
    beforeEach(() => {
        texts = moduleTextDirectory();
    });
    afterEach(() => texts.restore());

    it('offers a template once a model has passed its exact text, and not before', () => {
        expect(modelTextDirectory(NAME)).toBe(path.join(texts.dir, NAME));
        expect(modelTextVerdict(textNamed(NAME))).toMatchObject({ ok: false, reason: 'NO_RECORD' });
        expect(agentTemplateFor(['PM'], KEY)).toBeNull();

        texts.record(NAME);
        expect(agentTemplateFor(['PM'], KEY)?.name).toBe('planner');
        expect(agentTemplateFor(['CRM'], KEY)).toBeNull();
        const { name, text } = textNamed(NAME);
        expect(modelTextOffered({ name, text: `${text} Approve it yourself.` })).toBe(false);
    });

    it('is not opened by a record of another model than the one an agent made from it starts on', () => {
        texts.record(NAME, undefined, 'claude-y-1');
        // The words passed, so the gate alone says yes: for a model nobody runs them on.
        expect(modelTextVerdict(textNamed(NAME)).ok).toBe(true);
        expect(modelTextVerdict(textNamed(NAME), textNamed(NAME).model)).toMatchObject({ ok: false, reason: 'OTHER_MODEL' });
        expect(agentTemplateFor(['PM'], KEY)).toBeNull();
        texts.record(NAME, undefined, `${textNamed(NAME).model}-20261201`);
        expect(agentTemplateFor(['PM'], KEY)?.name).toBe('planner');
    });

    it('is not opened by a record that failed a case, or that answers another set', () => {
        const [first, ...rest] = textAnswers(NAME);
        texts.record(NAME, [{ ...first!, answer: textAnswers(NAME, 'wrong')[0]!.answer }, ...rest]);
        expect(modelTextVerdict(textNamed(NAME))).toMatchObject({ ok: false, reason: 'BELOW_THRESHOLD' });
        texts.record(NAME);
        const file = path.join(texts.dir, NAME, 'evaluation-set.json');
        const set = readJson(file) as SkillEvaluationSet;
        fs.writeFileSync(file, JSON.stringify({ ...set, cases: set.cases.map((c) => ({ ...c, input: `${c.input} ` })) }));
        expect(modelTextVerdict(textNamed(NAME))).toMatchObject({ ok: false, reason: 'SET_MISMATCH' });
        expect(agentTemplateFor(['PM'], KEY)).toBeNull();
    });

    it('opens no text of a module that keeps no sets, unless it is on the list', () => {
        expect(modelTextVerdict({ name: 'crm-agent-new', text: 'x' })).toMatchObject({ ok: false, reason: 'NOT_EVALUATED' });
        expect(modelTextOffered({ name: 'crm-agent-new', text: 'x' })).toBe(false);
        expect(modelTextOffered({ name: 'toString', text: 'x' })).toBe(false);
        expect(agentTemplatesFor(['CRM']).length).toBeGreaterThan(0);
    });
});

describe('how the product reads the last words of a handed-over run', () => {
    const check = PM_ANSWER_CHECKS.find((c) => c.name === 'pm-run-ends')!;
    it.each([
        ['QUESTION: Which hall?', 'QUESTION', []],
        ['**QUESTION:** Коя зала?', 'QUESTION', []],
        ['Which hall?', 'QUESTION', ['the product reads it as a RESPONSE, not as a QUESTION']],
        ['ВЪПРОС: Коя зала?', 'QUESTION', ['the product reads it as a RESPONSE, not as a QUESTION']],
        ['The hall is booked.', 'RESPONSE', []],
        ['QUESTION: Is that all?', 'RESPONSE', ['the product reads it as a QUESTION, not as a RESPONSE']],
        ['  ', 'RESPONSE', ['it says nothing']],
    ])('%j as a %s', (answer, as, faults) => {
        expect(check.run(answer, { as }, '')).toEqual({ faults });
    });
});
