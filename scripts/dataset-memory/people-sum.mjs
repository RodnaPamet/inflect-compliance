/** How long people waited in each step of one run: `node people-sum.mjs <run's directory>`. */
import { readFileSync } from 'node:fs';

const dir = process.argv[2];
const lines = (name) => readFileSync(`${dir}/${name}`, 'utf8').trim().split('\n');
const people = lines('people.jsonl').map((l) => JSON.parse(l));
const day = people[0].at.slice(0, 10);
/** When each step was first seen, from the import's own log. */
const seen = new Map();
for (const line of lines('import.log')) {
    const [time, status, ...rest] = line.split(' ');
    const step = status === 'COMPLETE' ? (rest.includes('PENDING') ? 'summaries' : 'after') : { QUEUED: 'before', CHECKING: 'check', LOADING: 'load' }[status];
    if (step && !seen.has(step)) seen.set(step, Date.parse(`${day}T${time}Z`));
}
const steps = [...seen].sort(([, a], [, b]) => a - b);
const stepOf = (at) => steps.findLast(([, from]) => from <= at)?.[0] ?? 'before';
const at = (list, share) => list[Math.min(list.length - 1, Math.floor(list.length * share))];
const table = {};
const add = (key, ms) => (table[key] ??= []).push(ms);
for (const { at: when, who, way, ms } of people) {
    const step = stepOf(Date.parse(when));
    add(`${step} · ${who} · ${way}`, ms);
    add(`${step} · all · ${way}`, ms);
}
console.log(steps.map(([step, from]) => `${step} from ${new Date(from).toISOString().slice(11, 19)}`).join(', '));
for (const key of Object.keys(table).sort()) {
    const all = table[key].sort((a, b) => a - b);
    console.log(`${key}: ${all.length} times, median ${at(all, 0.5)}, p95 ${at(all, 0.95)}, p99 ${at(all, 0.99)}, longest ${all.at(-1)} ms`);
}
const broke = people.filter((p) => p.how);
console.log(`errors: ${broke.length}`, [...new Set(broke.map((p) => `${p.what}: ${p.how}`))].slice(0, 10));
