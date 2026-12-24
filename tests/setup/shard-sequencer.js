/**
 * Which test files `--shard=K/N` runs.
 *
 * Jest's own split sorts the files by a hash of their path and cuts the list
 * into N equal slices. That evens out the NUMBER of files, not their time. On
 * the merge-queue run of #6762 (24 December 2026, ten shards, 4,314 files) a
 * file under `tests/integration` took 6.5 seconds on average and one under
 * `tests/unit` 1.5, and the slices held the two by chance: the shortest shard
 * did 14 minutes of tests and the longest 23.
 *
 * This deals the files out in turn, one folder of `tests/` after the other, so
 * every shard gets the same number of each kind to within one. On the times of
 * that run the longest shard does 19 minutes and the shortest 17. It keeps no
 * list of slow files, so there is nothing to bring up to date.
 *
 * What it shares with Jest's split: each file is in exactly one shard, every
 * runner works out the same answer from the file list alone, and adding a file
 * moves others between shards.
 *
 * Set as `testSequencer` in jest.config.js. The order inside a shard stays
 * Jest's (`sort` is inherited).
 */
const { createHash } = require('node:crypto');
const path = require('node:path');

const Sequencer = require('@jest/test-sequencer').default;

/** `node tests/integration`, `jsdom tests/rendered`: files of one kind cost about the same. */
function kindOf(project, relativePath) {
    return `${project} ${relativePath.split('/').slice(0, 2).join('/')}`;
}

class ShardSequencer extends Sequencer {
    shard(tests, { shardIndex, shardCount }) {
        return tests
            .map((test) => {
                const { config } = test.context;
                const relativePath = path
                    .relative(config.rootDir, test.path)
                    .split(path.sep)
                    .join('/');
                const kind = kindOf(config.displayName?.name ?? '', relativePath);
                const hash = createHash('sha1').update(relativePath).digest('hex');
                return { key: `${kind} ${hash}`, test };
            })
            .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
            .filter((_, position) => position % shardCount === shardIndex - 1)
            .map(({ test }) => test);
    }
}

module.exports = ShardSequencer;
