#!/usr/bin/env node
/**
 * Refuse a lockfile that brings in a version younger than the minimum release
 * age. The rule and its reasons are in `./lib/release-age.js`.
 *
 *   node scripts/check-lockfile-release-age.mjs --print-cutoff
 *       the newest publish time allowed, as an ISO time, for `npm update --before`
 *   node scripts/check-lockfile-release-age.mjs <base-lockfile> [<head-lockfile>]
 *       every version `head` has and `base` does not must be old enough
 *
 * `PUBLISHED_BEFORE` fixes the cutoff to one an earlier job printed. It can
 * only make the rule stricter.
 *
 * Exit 0: every introduced version is old enough. Exit 1: at least one is not,
 * or its age could not be read.
 */
import { readFileSync } from 'node:fs';
import releaseAge from './lib/release-age.js';

const { REGISTRY, introducedVersions, parseCutoff, refusalOf } = releaseAge;

const cutoff = parseCutoff(process.env.PUBLISHED_BEFORE);
const args = process.argv.slice(2);

if (args.includes('--print-cutoff')) {
    console.log(cutoff.toISOString());
    process.exit(0);
}

const [basePath, headPath = 'package-lock.json'] = args;
if (!basePath) {
    console.error('usage: check-lockfile-release-age.mjs <base-lockfile> [<head-lockfile>]');
    process.exit(1);
}
const readLock = (p) => JSON.parse(readFileSync(p, 'utf8'));

/** The registry's publish times for one package; undefined when they cannot be read. */
async function publishTimes(name) {
    // The full document: the abbreviated one npm installs from has no `time`.
    const res = await fetch(`${REGISTRY}${name.replaceAll('/', '%2f')}`);
    if (!res.ok) return undefined;
    return (await res.json()).time;
}

const introduced = introducedVersions(readLock(basePath), readLock(headPath));
let refused = 0;
const timesByName = new Map();
for (const entry of introduced) {
    if (!timesByName.has(entry.name)) {
        timesByName.set(entry.name, await publishTimes(entry.name).catch(() => undefined));
    }
    const time = timesByName.get(entry.name);
    const refusal = refusalOf(entry, time, cutoff);
    if (refusal) {
        refused += 1;
        console.log(`::error title=Release too new to propose::${entry.name}@${entry.version} ${refusal}`);
    } else {
        console.log(`${entry.name}@${entry.version}: published ${time[entry.version]}`);
    }
}
console.log(`${introduced.length} version(s) introduced, ${refused} refused; cutoff ${cutoff.toISOString()}`);
process.exit(refused ? 1 : 0);
