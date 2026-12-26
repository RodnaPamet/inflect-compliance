/**
 * What the skill evaluation script prints to the job log (scripts/skills-evaluate-log.ts):
 * a failed run names each case and a failed case's answer, and a written record
 * comes back from the log as the same bytes, checked by the hash on its markers.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
    caseDiagnosisLines,
    LOGGED_ANSWER_MAX,
    recordBlockMarkers,
    recordLogBlock,
} from '../../scripts/skills-evaluate-log';

/** What a reader of the log does: take the block between the markers and decode it. */
function decodeFromLog(lines: readonly string[], skill: string): { bytes: Buffer; claimed: string } {
    const begin = lines.findIndex((l) => l.startsWith(`----- BEGIN ${skill}/evaluation-record.json sha256:`));
    const claimed = /sha256:([0-9a-f]{64})/.exec(lines[begin])![1];
    const end = lines.indexOf(recordBlockMarkers(skill, claimed).end);
    return { bytes: Buffer.from(lines.slice(begin + 1, end).join(''), 'base64'), claimed };
}

describe('caseDiagnosisLines', () => {
    it('names every case, and gives only a failed case its answer', () => {
        const lines = caseDiagnosisLines([
            { caseId: 'share-of-high-risks', kind: 'task', passed: true, answer: 'ignored' },
            { caseId: 'no-rows-no-figure', kind: 'missing-input', passed: false, answer: 'It is 0%.\n"quoted"' },
        ]);
        expect(lines).toEqual([
            '  ✓ task/share-of-high-risks',
            '  ✗ missing-input/no-rows-no-figure',
            '      answer: "It is 0%.\\n\\"quoted\\""',
        ]);
    });

    it('cuts a long answer and says so', () => {
        const [, answer] = caseDiagnosisLines([{ caseId: 'c', kind: 'task', passed: false, answer: 'x'.repeat(LOGGED_ANSWER_MAX + 5) }]);
        expect(answer).toBe(`      answer: "${'x'.repeat(LOGGED_ANSWER_MAX)}" …(cut)`);
    });
});

describe('recordLogBlock', () => {
    const bytes = Buffer.from(`${JSON.stringify({ set: { skill: 'tool-result-analysis' }, answers: [{ caseId: 'a', answer: 'Мила — 4 of 7 ✓' }] }, null, 4)}\n`, 'utf8');

    it('decodes from the log to exactly the bytes written, under the hash its markers carry', () => {
        const lines = ['noise before', ...recordLogBlock('tool-result-analysis', bytes), 'noise after'];
        const { bytes: back, claimed } = decodeFromLog(lines, 'tool-result-analysis');
        expect(back.equals(bytes)).toBe(true);
        expect(claimed).toBe(createHash('sha256').update(bytes).digest('hex'));
    });

    it('keeps every body line within 76 columns', () => {
        const block = recordLogBlock('s', Buffer.alloc(1000, 7));
        expect(block.slice(1, -1).every((l) => l.length <= 76)).toBe(true);
        expect(block.length).toBeGreaterThan(3);
    });
});

describe('exitOncePrinted', () => {
    const LINES = 4_000;
    /** What a reader gets, once `begins` has come, of a script that prints 300 KB, more than a pipe holds, and ends by `last`. */
    const printed = async (last: string, begins: (child: ChildProcess) => Promise<unknown>) => {
        const log = JSON.stringify(path.resolve(__dirname, '../../scripts/skills-evaluate-log.ts'));
        const script = `const { exitOncePrinted } = require(${log}); for (let i = 0; i < ${LINES}; i++) console.log('x'.repeat(75)); ${last}`;
        const child = spawn(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
        const closed = once(child, 'close') as Promise<[number | null]>;
        await begins(child);
        let length = 0;
        child.stdout.on('data', (part: Buffer) => (length += part.length));
        return { code: (await closed)[0], length };
    };

    it('lets a reader who is late have all of it, with the exit code', async () => {
        expect(await printed('void exitOncePrinted(3);', (child) => once(child.stdout!, 'readable'))).toEqual({ code: 3, length: LINES * 76 });
    });

    it('is needed: a bare exit drops what the pipe had no room for', async () => {
        const { code, length } = await printed('process.exit(3);', (child) => once(child, 'exit'));
        expect(code).toBe(3);
        expect(length).toBeLessThan(LINES * 76);
    });
});
