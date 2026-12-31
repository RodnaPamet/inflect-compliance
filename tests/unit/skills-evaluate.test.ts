/**
 * The recorder of evaluation records (`scripts/skills-evaluate.ts`) on the modules'
 * texts (Islestone module 6.6b), against a stand-in for the API: nothing here is
 * asked of a model. What is held: what a request says, that a record is written
 * only when it passes, and that a record a job printed comes back out of its log
 * as the same bytes, or not at all.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { EVALUATION_RECORD_FILE } from '@/lib/agentic/flue/skills/mount-gate';
import { modelTextVerdict } from '@/lib/modules/model-texts';
import { moduleModelTexts } from '../../scripts/module-text-evaluation';
import { main } from '../../scripts/skills-evaluate';
import { moduleTextDirectory, TEXT_ANSWERS } from '../helpers/module-text-fixture';

const NAME = 'pm-agent-project-status';
const RULES = 'pm-assistant-rules';
const text = (name: string) => moduleModelTexts().find((t) => t.name === name)!;

interface Asked {
    model: string;
    system: string;
    thinking?: unknown;
    output_config?: unknown;
    messages: Array<{ content: string }>;
}

let texts: ReturnType<typeof moduleTextDirectory>;
let asked: Asked[];
let printed: string[];
let side: 'right' | 'wrong';
const realFetch = global.fetch;
const key = process.env.ANTHROPIC_API_KEY;

/** The answer written by hand for the case whose input this is. */
function answerTo(input: string): string {
    for (const [name, answers] of Object.entries(TEXT_ANSWERS)) {
        const { cases } = JSON.parse(fs.readFileSync(path.join(texts.dir, name, 'evaluation-set.json'), 'utf8')) as { cases: Array<{ id: string; input: string }> };
        const found = cases.find((c) => c.input === input);
        if (found) return answers[found.id]![side];
    }
    throw new Error('no case has this input');
}

beforeEach(() => {
    texts = moduleTextDirectory();
    asked = [];
    printed = [];
    side = 'right';
    process.env.ANTHROPIC_API_KEY = 'not-a-key';
    global.fetch = jest.fn(async (_url: string, init: { body: string }) => {
        const body = JSON.parse(init.body) as Asked;
        asked.push(body);
        return new Response(JSON.stringify({ model: `${body.model}-20261201`, stop_reason: 'end_turn', content: [{ type: 'text', text: answerTo(body.messages[0]!.content) }] }));
    }) as unknown as typeof fetch;
    for (const on of ['log', 'error'] as const) jest.spyOn(console, on).mockImplementation((line: string) => void printed.push(line));
});
afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = realFetch;
    if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = key;
    texts.restore();
    fs.rmSync(path.join(process.cwd(), 'skill-evaluation-failures', `${NAME}.json`), { force: true });
});

const recordFile = (name: string) => path.join(texts.dir, name, EVALUATION_RECORD_FILE);
/** A job's log as GitHub gives it, with the time in front of each line. */
const asJobLog = (lines: readonly string[]) => lines.flatMap((l) => l.split('\n')).map((l) => `2026-12-27T02:20:00.1234567Z ${l}`).join('\r\n');

function savedLog(content: string): string {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'job-log-')), 'job.log');
    fs.writeFileSync(file, content);
    return file;
}

it('asks each case in the place the text has in the product, and a record that passes opens the gate', async () => {
    expect(await main(['--text', NAME])).toBe(0);
    const { system, model } = text(NAME);
    expect(asked).toHaveLength(6);
    expect(asked[0]).toMatchObject({ model, system, thinking: { type: 'adaptive' }, output_config: { effort: 'medium' } });
    expect(modelTextVerdict(text(NAME))).toMatchObject({ ok: true });
    expect(fs.existsSync(recordFile(RULES))).toBe(false);
});

it('sends the assistant’s rules without a thinking configuration, as the assistant does', async () => {
    expect(await main(['--text', RULES])).toBe(0);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.filter((a) => a.thinking !== undefined || a.output_config !== undefined)).toEqual([]);
});

it('--texts asks every text that has a set, and no text by an unknown name', async () => {
    expect(await main(['--texts'])).toBe(0);
    expect(Object.keys(TEXT_ANSWERS).filter((name) => !fs.existsSync(recordFile(name)))).toEqual([]);
    asked = [];
    expect(await main(['--text', 'crm-agent-sales-brief'])).toBe(2);
    expect(asked).toEqual([]);
    await expect(main(['--text'])).rejects.toThrow('--text needs a value');
});

it('writes no record for answers that do not pass, and says which', async () => {
    side = 'wrong';
    expect(await main(['--text', NAME])).toBe(1);
    expect(fs.existsSync(recordFile(NAME))).toBe(false);
    expect(printed.join('\n')).toContain('BELOW_THRESHOLD');
    expect(printed.join('\n')).not.toContain('----- BEGIN');
});

describe('--from-log', () => {
    async function runOnce(): Promise<{ log: string; bytes: Buffer }> {
        await main(['--text', NAME]);
        const bytes = fs.readFileSync(recordFile(NAME));
        fs.rmSync(recordFile(NAME));
        const log = asJobLog(printed);
        [printed, asked] = [[], []];
        return { log, bytes };
    }

    // `gh run view --log` writes the job and the step in front of each line, tabs between.
    it.each([['as GitHub gives it', ''], ['as `gh` gives it', 'Evaluate skills\tRun the evaluation\t']])('writes a job’s record out of its log %s, byte for byte, and asks nobody', async (_form, front) => {
        const { log, bytes } = await runOnce();
        delete process.env.ANTHROPIC_API_KEY;
        expect(await main(['--from-log', savedLog(log.split('\n').map((l) => front + l).join('\n'))])).toBe(0);
        expect(fs.readFileSync(recordFile(NAME)).equals(bytes)).toBe(true);
        expect(asked).toEqual([]);
    });

    it.each([
        ['a byte is changed', (log: string) => log.replace(/(BEGIN[^\n]*\n\S+ )./, '$1A'), 'its bytes do not have the hash it names'],
        ['its end is missing', (log: string) => log.slice(0, log.indexOf('----- END')), 'its end is not in the log'],
        ['it names a file of its own choosing', (log: string) => log.replace(/BEGIN \S+/, 'BEGIN ../../package.json').replace(/END \S+/, 'END ../../package.json'), 'no skill, persona or text'],
    ])('writes nothing when %s', async (_what, spoil, why) => {
        const { log } = await runOnce();
        expect(spoil(log)).not.toBe(log);
        expect(await main(['--from-log', savedLog(spoil(log))])).toBe(1);
        expect(fs.existsSync(recordFile(NAME))).toBe(false);
        expect(printed.join('\n')).toContain(why);
    });

    it('writes nothing for a set that changed since, and fails on a log without a record', async () => {
        const { log } = await runOnce();
        const file = path.join(texts.dir, NAME, 'evaluation-set.json');
        const set = JSON.parse(fs.readFileSync(file, 'utf8')) as { cases: Array<{ input: string }> };
        fs.writeFileSync(file, JSON.stringify({ ...set, cases: set.cases.map((c) => ({ ...c, input: `${c.input} ` })) }));
        expect(await main(['--from-log', savedLog(log)])).toBe(1);
        expect(printed.join('\n')).toContain('SET_MISMATCH');
        expect(await main(['--from-log', savedLog('2026-12-27T02:20:00Z nothing here')])).toBe(1);
        expect(fs.existsSync(recordFile(NAME))).toBe(false);
    });
});
