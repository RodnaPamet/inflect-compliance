/**
 * The split of the test files over CI's shards (`tests/setup/shard-sequencer.js`).
 *
 * A mistake here is silent in the worst way: a file that lands on no shard never
 * runs, and every shard is still green.
 */
import * as path from 'node:path';

const ShardSequencer = require('../setup/shard-sequencer');

const ROOT = path.resolve(__dirname, '../..');

type FakeTest = { path: string; context: { config: { rootDir: string; displayName: { name: string } } } };

function files(project: string, folder: string, count: number): FakeTest[] {
    return Array.from({ length: count }, (_, i) => ({
        path: path.join(ROOT, folder, `${folder.replace(/\W/g, '-')}-${i}.test.ts`),
        context: { config: { rootDir: ROOT, displayName: { name: project } } },
    }));
}

const ALL = [
    ...files('node', 'tests/integration', 91),
    ...files('node', 'tests/unit', 244),
    ...files('node', 'tests/unit/usecases', 13),
    ...files('jsdom', 'tests/rendered', 92),
    ...files('node', 'tests/pdf', 2),
];

function split(tests: FakeTest[], shardCount: number): string[][] {
    const sequencer = new ShardSequencer({ contexts: [], globalConfig: {} });
    return Array.from({ length: shardCount }, (_, i) =>
        sequencer.shard(tests, { shardIndex: i + 1, shardCount }).map((t: FakeTest) => t.path),
    );
}

describe('the split of the test files over the shards', () => {
    it.each([1, 3, 10])('puts every file on exactly one of %i shards', (shardCount) => {
        const dealt = split(ALL, shardCount).flat();
        expect(dealt).toHaveLength(ALL.length);
        expect(new Set(dealt)).toEqual(new Set(ALL.map((t) => t.path)));
    });

    it('gives every shard as many files of each folder as any other, to within one', () => {
        const shards = split(ALL, 10);
        for (const folder of ['tests/integration/', 'tests/unit/', 'tests/rendered/', 'tests/pdf/', '']) {
            const counts = shards.map((s) => s.filter((f) => f.startsWith(path.join(ROOT, folder))).length);
            expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
        }
    });

    it('does not depend on the order in which the files were found', () => {
        const sorted = split(ALL, 10);
        const reversed = split([...ALL].reverse(), 10);
        expect(reversed).toEqual(sorted);
    });

    it('is the split the test configuration uses', () => {
        const config = require('../../jest.config.js');
        expect(config.testSequencer).toBe('<rootDir>/tests/setup/shard-sequencer.js');
    });
});
