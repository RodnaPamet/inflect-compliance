/**
 * Run each skill's evaluation set through a model and write the evaluation
 * record the mount gate requires (#3666).
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT THIS SCRIPT IS FOR
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * A skill is mounted only when a committed `evaluation-record.json` — its
 * evaluation set plus the answers a named model revision gave — passes the
 * set's thresholds, recomputed from the raw answers
 * (`src/lib/agentic/flue/skills/mount-gate.ts`). This is the only thing that
 * makes one. Like `scripts/eval-identity-match.ts`, it is deliberately dumb: it
 * asks, it records, and it refuses to write a record it knows will not pass. It
 * grades nothing itself — `checkEvaluationRecord` does, the same function the
 * gate calls.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * HOW A CASE IS ASKED
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The system prompt is the skill's instructions, exactly as activation delivers
 * them to a run; the user message is the case's input. One request per case, no
 * conversation, no tools. No sampling parameters are sent: current models
 * reject non-default sampling. Thinking is sent AS THE RUNTIME SENDS IT,
 * because the record should show how the model behaves as the runtime calls
 * it, not under settings the runtime never uses: for a model that takes
 * adaptive thinking (`takesAdaptiveThinking`, the predicate the runtime's
 * provider uses), `thinking: { type: "adaptive" }` at effort `medium`, Flue's
 * default level. A model that takes a budget gets no thinking configuration:
 * pi chooses its budget, and no record is made for one today.
 *
 * The model is the one the Flue runtime's external provider names —
 * `AGENT_FLUE_MODEL`, defaulting as `src/env.ts` does (`claude-sonnet-5-5`) —
 * unless `--model` says otherwise. Not `ANTHROPIC_MODEL`: that is the
 * compliance-posture summary's and the risk suggestions' model, and the agent
 * runtime has its own (owner decision, 2026-10-18). The record stores the revision the API REPORTED, not the one
 * asked for, and a run in which two answers report different revisions writes
 * nothing.
 *
 * A module's question (Islestone module 7.9) is asked like a skill, by the same
 * `--skill`, and with the answer's shape that its door sends beside the text.
 *
 * The cases are synthetic and authored in this repository; no tenant data is
 * sent. The request goes to the same API, under the same credential, that the
 * runtime's external provider already uses.
 *
 * ── Usage ───────────────────────────────────────────────────────────────────
 *
 *   ANTHROPIC_API_KEY=... npm run skills:evaluate                      # every skill with a set, the modules' too
 *   ANTHROPIC_API_KEY=... npm run skills:evaluate -- --skill soa-authoring
 *   ANTHROPIC_API_KEY=... npm run skills:evaluate -- --model claude-haiku-4-5
 *   ANTHROPIC_API_KEY=... npm run skills:evaluate -- --personas        # the agent personas
 *   ANTHROPIC_API_KEY=... npm run skills:evaluate -- --persona risk-analysis
 *   ANTHROPIC_API_KEY=... npm run skills:evaluate -- --texts           # the modules' other texts
 *   ANTHROPIC_API_KEY=... npm run skills:evaluate -- --text pm-handed-over-run
 *   npm run skills:evaluate -- --from-log job.log                      # asks nobody: takes a run's records out of its log
 *
 * A persona is not a Flue skill: it is asked with the engine's preamble and its
 * own instructions, on the model the Tool Runner uses for its tier, at its own
 * effort. `--model` replaces the model for every target. Its set and record live
 * under `evals/personas/` (`scripts/persona-evaluation.ts`).
 *
 * A module's other texts, such as its agent templates and what the assistant is
 * told about it, are asked each in the place it has in the product
 * (`scripts/module-text-evaluation.ts`). The assistant sends no thinking
 * configuration, so none is sent for its rules either.
 *
 * An organisation-level key also needs `ANTHROPIC_WORKSPACE_ID=wrkspc_...`;
 * a key created inside a workspace does not.
 *
 * In CI it runs from the manual workflow `.github/workflows/skills-evaluate.yml`,
 * which holds the credential as a repository secret and uploads the records as
 * an artifact to be committed in a pull request. Each written record is also
 * printed to the log, base64 between marker lines carrying its SHA-256, and a
 * run that does not pass names each case and a failed case's answer there
 * (`scripts/skills-evaluate-log.ts`): the job log is what the owner's tooling
 * can read. `--from-log` is the way back: it takes each block out of a saved log,
 * holds it to its hash and to the gate, and writes it where the gate looks for it.
 *
 * Exits non-zero if any skill's record would not pass; that skill's record is
 * not written, and its per-kind result is printed. Its answers go to
 * `skill-evaluation-failures/<skill>.json` instead, with each case marked
 * passed or not — gitignored, outside the skills tree, and never a record.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { skillDirectory } from '../src/lib/agentic/flue/skills';
import {
    answerCheckVerdict,
    answerPasses,
    checkEvaluationRecord,
    checkEvaluationSet,
    readEvaluationSet,
    type EvaluationSubject,
} from '../src/lib/agentic/flue/skills/evaluation-record';
import { EVALUATION_RECORD_FILE } from '../src/lib/agentic/flue/skills/mount-gate';
import { shippedDocuments } from '../src/lib/agentic/flue/skills/resolve';
import { takesAdaptiveThinking } from '../src/lib/agentic/flue/thinking-shape';
import { AGENT_PERSONAS } from '../src/lib/agentic/personas';
import { canonicalJson } from '../src/lib/canonical-json';
import { toolRunnerModelFor } from '../src/lib/agentic/tool-runner/client';
import { GRANTED_MODULES } from '../src/lib/modules/gate';
import { modelTextSubject } from '../src/lib/modules/model-texts';
import { questionFormat } from '../src/lib/modules/questions';
import { modelTextRecordPath, modelTextSetPath, moduleModelTexts } from './module-text-evaluation';
import { personaRecordPath, personaSubject, personaSystemPrompt, readPersonaSet } from './persona-evaluation';
import { caseDiagnosisLines, exitOncePrinted, guardCountLines, recordLogBlock, recordsInLog, skillRecordName } from './skills-evaluate-log';

/** Where a run that did not pass leaves its answers for diagnosis. Gitignored. */
const FAILURES_DIR = path.join(process.cwd(), 'skill-evaluation-failures');

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
/** `src/env.ts`'s default for `AGENT_FLUE_MODEL`, the agent runtime's model. */
const DEFAULT_MODEL = 'claude-sonnet-5-5';
/**
 * Room for adaptive thinking AND the answer: thinking tokens count against
 * `max_tokens`, and a case cut off mid-answer would be graded as a wrong one.
 */
const MAX_TOKENS = 16_000;
const TIMEOUT_MS = 300_000;
/** Flue's default thinking level, which the runtime sends as the effort. */
const RUNTIME_EFFORT = 'medium';
const MAX_ATTEMPTS = 4;

interface Args {
    skill: string | null;
    /** Evaluate the agent personas instead of the skills; `--persona <key>` for one. */
    personas: boolean;
    persona: string | null;
    /** Evaluate the modules' other texts instead; `--text <name>` for one. */
    texts: boolean;
    text: string | null;
    /** `--model`, or null: each target then uses the model its own runs use. */
    model: string | null;
    /** A saved job log to take records out of. Nothing is asked. */
    fromLog: string | null;
}

function parseArgs(argv: readonly string[]): Args {
    let skill: string | null = null;
    let personas = false;
    let persona: string | null = null;
    let texts = false;
    let text: string | null = null;
    let model: string | null = null;
    let fromLog: string | null = null;
    // A flag with no value is refused, never read as "all of them": every case
    // is a paid request, and a full run overwrites committed records.
    const valueOf = (flag: string, value: string | undefined): string => {
        if (!value) throw new Error(`${flag} needs a value`);
        return value;
    };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--skill') skill = valueOf('--skill', argv[++i]);
        else if (argv[i] === '--personas') personas = true;
        else if (argv[i] === '--persona') persona = valueOf('--persona', argv[++i]);
        else if (argv[i] === '--texts') texts = true;
        else if (argv[i] === '--text') text = valueOf('--text', argv[++i]);
        else if (argv[i] === '--model') model = valueOf('--model', argv[++i]);
        else if (argv[i] === '--from-log') fromLog = valueOf('--from-log', argv[++i]);
        else throw new Error(`unknown argument ${argv[i]}`);
    }
    return { skill, personas: personas || persona !== null, persona, texts: texts || text !== null, text, model, fromLog };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The credential, and the workspace an organisation-level key must name.
 *
 * A key created inside a workspace carries its workspace; an organisation key
 * does not, and the API refuses its requests unless `anthropic-workspace-id`
 * says which workspace they belong to. The header is sent only when
 * `ANTHROPIC_WORKSPACE_ID` is set, so a workspace key works unchanged.
 */
interface ApiAuth {
    apiKey: string;
    workspaceId: string | null;
}

/** One case, one request. Returns the text the model gave and the revision the API reported. */
async function ask(auth: ApiAuth, { model, effort, system, format }: Target, input: string): Promise<{ answer: string; revision: string }> {
    const adaptive = effort !== null && takesAdaptiveThinking(model);
    for (let attempt = 1; ; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
        let res: Response;
        try {
            res = await fetch(ANTHROPIC_API_URL, {
                method: 'POST',
                headers: {
                    'x-api-key': auth.apiKey,
                    ...(auth.workspaceId ? { 'anthropic-workspace-id': auth.workspaceId } : {}),
                    'anthropic-version': ANTHROPIC_VERSION,
                    'content-type': 'application/json',
                },
                body: JSON.stringify({
                    model,
                    max_tokens: MAX_TOKENS,
                    ...(adaptive ? { thinking: { type: 'adaptive' } } : {}),
                    ...(adaptive || format ? { output_config: { ...(adaptive ? { effort } : {}), ...(format ? { format } : {}) } } : {}),
                    system,
                    messages: [{ role: 'user', content: input }],
                }),
                signal: controller.signal,
            });
        } finally {
            clearTimeout(timer);
        }
        if (res.ok) {
            const data = (await res.json()) as {
                model?: string;
                stop_reason?: string;
                content?: Array<{ type?: string; text?: string }>;
            };
            if (typeof data.model !== 'string' || !data.model) throw new Error('the API reported no model revision');
            // A truncated answer is not an answer, and grading it would record
            // a fault of this script's budget as the model's mistake.
            if (data.stop_reason === 'max_tokens') throw new Error(`an answer was cut off at max_tokens (${MAX_TOKENS})`);
            // A refusal is an answer, and an empty one: it fails every case
            // that requires content, which is the honest grade for it.
            const answer = data.stop_reason === 'refusal'
                ? ''
                : (data.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n');
            return { answer, revision: data.model };
        }
        const retryable = res.status === 429 || res.status >= 500;
        if (!retryable || attempt >= MAX_ATTEMPTS) {
            const body = await res.text().catch(() => '');
            throw new Error(`Anthropic API error ${res.status}: ${body.slice(0, 200)}`);
        }
        const after = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 60) * 1000 : 2 ** attempt * 1000);
    }
}

/** A skill, a persona or a module's text, with what is asked of the model and where its record goes. */
interface Target {
    subject: EvaluationSubject;
    system: string;
    /** A module's question alone: the shape its door holds the answer to. */
    format?: ReturnType<typeof questionFormat>;
    rawSet: unknown;
    model: string;
    /** Null sends no thinking configuration at all. */
    effort: string | null;
    out: string;
    /** The record's name in the log block, when it is not a skill's. */
    logName?: string;
}

async function evaluate(auth: ApiAuth, target: Target): Promise<boolean> {
    const { subject: skill, rawSet, out } = target;
    const setCheck = checkEvaluationSet(rawSet, skill);
    if (!setCheck.ok) {
        console.error(`✗ ${skill.name}: the set is not usable (${setCheck.reason}: ${setCheck.detail})`);
        return false;
    }

    const answers: Array<{ caseId: string; answer: string }> = [];
    const revisions = new Set<string>();
    for (const c of setCheck.set.cases) {
        const { answer, revision } = await ask(auth, target, c.input);
        answers.push({ caseId: c.id, answer });
        revisions.add(revision);
    }
    if (revisions.size !== 1) {
        console.error(`✗ ${skill.name}: answers came from more than one revision (${[...revisions].join(', ')}); nothing written`);
        return false;
    }

    const record = {
        // The set exactly as committed, so the gate's SET_MISMATCH comparison
        // holds — never the parsed copy, which would carry Zod's defaults.
        set: rawSet,
        model: { provider: 'anthropic', revision: [...revisions][0] },
        ranAt: new Date().toISOString(),
        answers,
    };
    const verdict = checkEvaluationRecord(record, skill);
    const outcomes = setCheck.set.cases.map((c) => {
        const answer = answers.find((a) => a.caseId === c.id)?.answer ?? '';
        return { caseId: c.id, kind: c.kind, passed: answerPasses(c.expect, answer, c.input), answer, check: answerCheckVerdict(c.expect, answer, c.input) };
    });
    for (const line of guardCountLines(outcomes)) console.log(line);
    if (!verdict.ok) {
        // Kept for DIAGNOSIS, never as a record: outside the skills tree, under a
        // gitignored directory, and named for the skill rather than
        // `evaluation-record.json`, so the mount gate cannot read it and nobody
        // can commit it by accident. It says which case failed and with what
        // answer, which a pass rate alone cannot — an expectation a correct
        // answer misses and an answer that is wrong look identical as a ratio.
        const failed = path.join(FAILURES_DIR, `${skill.name}.json`);
        fs.mkdirSync(FAILURES_DIR, { recursive: true });
        fs.writeFileSync(failed, `${JSON.stringify({
            ...record,
            verdict: { reason: verdict.reason, detail: verdict.detail },
            cases: outcomes.map(({ caseId, kind, passed, check }) => ({ caseId, kind, passed, ...(check ? { faults: check.faults } : {}) })),
        }, null, 4)}\n`);
        console.error(`✗ ${skill.name}: ${verdict.reason} — ${verdict.detail}; nothing written (diagnosis in ${path.relative(process.cwd(), failed)})`);
        // The log is the only place the owner's tooling can read the diagnosis.
        for (const line of caseDiagnosisLines(outcomes)) console.error(line);
        return false;
    }
    const bytes = Buffer.from(`${JSON.stringify(record, null, 4)}\n`, 'utf8');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, bytes);
    const rates = Object.entries(verdict.rates).map(([k, v]) => `${k} ${(v * 100).toFixed(0)}%`).join(', ');
    console.log(`✓ ${skill.name} on ${record.model.revision}: ${rates} → ${path.relative(process.cwd(), out)}`);
    // The record as written, so it can be committed from the log byte for byte.
    for (const line of recordLogBlock(skill.name, bytes, target.logName)) console.log(line);
    return true;
}

/** The whole run; its answer is the exit code. Exported for `tests/unit/skills-evaluate.test.ts`, which stands in for the API. */
export async function main(argv: readonly string[]): Promise<number> {
    const args = parseArgs(argv);
    if (args.fromLog !== null) return writeFromLog(args.fromLog);
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
        console.error('ANTHROPIC_API_KEY is not set. A record can only be made by asking a real model.');
        return 2;
    }
    const auth: ApiAuth = { apiKey, workspaceId: process.env.ANTHROPIC_WORKSPACE_ID?.trim() || null };
    const targets = args.personas ? personaTargets(args) : args.texts ? textTargets(args) : skillTargets(args);
    if (targets.length === 0) {
        console.error('Nothing to evaluate: no skill, persona or text of that name has an evaluation set.');
        return 2;
    }
    let failed = 0;
    for (const target of targets) {
        if (!(await evaluate(auth, target))) failed += 1;
    }
    return failed > 0 ? 1 : 0;
}

/**
 * Take the records a run printed out of its saved job log and write each where
 * its gate looks. The log is no authority: a block counts only when its bytes
 * have the hash it names, and when it passes for the text and the set as they are
 * committed here, which is what the gate will ask again.
 */
function writeFromLog(file: string): number {
    const none = { skill: null, persona: null, text: null, model: null };
    const targets = [...skillTargets(none), ...personaTargets(none), ...textTargets(none)];
    const found = recordsInLog(fs.readFileSync(file, 'utf8'));
    let written = 0;
    for (const { name, bytes, fault } of found) {
        const target = targets.find((t) => (t.logName ?? skillRecordName(t.subject.name)) === name);
        const says = (why: string) => console.error(`✗ ${name}: ${why}; nothing written`);
        if (fault) says(fault);
        else if (!target) says('no skill, persona or text of this repository has a record of this name');
        else {
            const record = JSON.parse(bytes.toString('utf8')) as { set?: unknown };
            const verdict = checkEvaluationRecord(record, target.subject);
            if (!verdict.ok) says(`${verdict.reason} (${verdict.detail})`);
            else if (canonicalJson(record.set) !== canonicalJson(target.rawSet)) says('SET_MISMATCH (it answers another set than the committed one)');
            else {
                fs.writeFileSync(target.out, bytes);
                console.log(`✓ ${path.relative(process.cwd(), target.out)}: ${verdict.record.model.revision}, ${verdict.record.ranAt}`);
                written += 1;
            }
        }
    }
    if (found.length === 0) console.error('The log holds no record: is it the whole log of the job, and did anything pass?');
    return written === 0 || written < found.length ? 1 : 0;
}

function personaTargets({ persona: key, model }: Pick<Args, 'persona' | 'model'>): Target[] {
    return AGENT_PERSONAS.filter((p) => key === null || p.key === key).map((p) => ({
        subject: personaSubject(p),
        system: personaSystemPrompt(p),
        rawSet: readPersonaSet(p.key),
        // The Tool Runner's own model for the persona's tier, and its effort:
        // a record on another model would describe runs nobody has.
        model: model ?? toolRunnerModelFor(p.modelTier),
        effort: p.effort,
        out: personaRecordPath(p.key),
        logName: path.relative(process.cwd(), personaRecordPath(p.key)),
    }));
}

/** The modules' other texts that have a set; one without is on the list of `model-texts.ts` that says what it waits for. */
function textTargets({ text: name, model }: Pick<Args, 'text' | 'model'>): Target[] {
    return moduleModelTexts().flatMap((t) => {
        const [set, out] = [modelTextSetPath(t.name), modelTextRecordPath(t.name)];
        if ((name !== null && t.name !== name) || set === null || out === null) return [];
        return [{
            subject: modelTextSubject(t),
            system: t.system,
            rawSet: JSON.parse(fs.readFileSync(set, 'utf8')) as unknown,
            model: model ?? t.model,
            effort: t.effort,
            out,
            logName: path.relative(process.cwd(), out),
        }];
    });
}

function skillTargets({ skill: name, model }: Pick<Args, 'skill' | 'model'>): Target[] {
    const { skills, refused } = shippedDocuments(GRANTED_MODULES);
    for (const r of refused) console.error(`- ${r.name}: refused by the text scan (${r.rules.join(', ')}); not evaluated`);
    return skills
        .filter((s) => s.metadata.evaluation !== undefined && (name === null || s.name === name))
        .map((s) => ({
            subject: s,
            system: s.instructions,
            format: questionFormat(s.name),
            rawSet: readEvaluationSet(s),
            model: model ?? (process.env.AGENT_FLUE_MODEL || DEFAULT_MODEL),
            effort: RUNTIME_EFFORT,
            out: path.join(skillDirectory(s.name), EVALUATION_RECORD_FILE),
        }));
}

if (require.main === module) {
    main(process.argv.slice(2)).then(
        (code) => exitOncePrinted(code),
        (err: unknown) => {
            console.error(err instanceof Error ? err.message : String(err));
            return exitOncePrinted(1);
        },
    );
}
