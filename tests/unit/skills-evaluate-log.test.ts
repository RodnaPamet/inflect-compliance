/**
 * What the skill evaluation script prints to the job log (scripts/skills-evaluate-log.ts):
 * a failed run names each case and a failed case's answer, and a written record
 * comes back from the log as the same bytes, checked by the hash on its markers.
 */
import { createHash } from 'node:crypto';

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
