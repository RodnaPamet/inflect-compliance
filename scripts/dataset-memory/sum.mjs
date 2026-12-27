/** The figures of one run: `node sum.mjs <run's directory>`. */
import { readFileSync } from 'node:fs';

const dir = process.argv[2];
const lines = (name) => readFileSync(`${dir}/${name}`, 'utf8').trim().split('\n');
const json = (name) => lines(name).map((l) => JSON.parse(l));
const memory = lines('memory.log').map((l) => Object.fromEntries(l.split(' ').slice(1).map((p) => [p.split('=')[0], Number(p.split('=')[1])])));
const peak = (key) => Math.max(...memory.map((m) => m[key]));
const loop = json('loop.jsonl');
const beside = json('beside.jsonl');
const at = (list, share) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * share))];
const waits = beside.filter((b) => b.what === 'wait').map((b) => b.ms);
const ended = {};
for (const { what, how } of beside.filter((b) => b.round)) (ended[what] ??= {})[how.slice(0, 60)] = ((ended[what] ?? {})[how.slice(0, 60)] ?? 0) + 1;

console.log(JSON.stringify({
    peakMb: Object.fromEntries(['hwm', 'anon', 'file', 'held', 'docker', 'usage'].map((k) => [k, peak(k)])),
    failcnt: peak('failcnt'), kills: peak('kills'),
    heapMb: Math.max(...loop.map((l) => l.heap)), buffersMb: Math.max(...loop.map((l) => l.buffers)),
    loopMs: { p99: loop.at(-1).p99AllMs, longest: Math.max(...loop.map((l) => l.maxMs)) },
    waitMs: { jobs: waits.length, median: at(waits, 0.5), p95: at(waits, 0.95), longest: Math.max(...waits) },
    ended, broke: beside.filter((b) => b.what === 'BROKE'),
    import: lines('import.log').slice(-3),
}, null, 1));
