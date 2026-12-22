/**
 * How old must a release be before automation may propose it?
 *
 * A version published minutes ago has been read by nobody. Compromised
 * releases of npm packages are usually found and unpublished within days, so
 * waiting is the cheapest review there is, and a pull request that merges
 * itself (`.github/workflows/override-freshness.yml`) has no other reader.
 *
 * The rule is about the version's PUBLISH TIME in the registry's own metadata,
 * and it covers every version a lockfile change brings in, not only the
 * package that was asked for: `npm update foo` also takes whatever new
 * versions `foo` depends on.
 *
 * Everything here answers "refused" when it cannot tell: a version with no
 * publish time, from another host, or with no integrity hash is not old, it is
 * unknown.
 */
'use strict';

const MIN_RELEASE_AGE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const REGISTRY = 'https://registry.npmjs.org/';

/** The newest publish time a proposed version may have. @param {Date} now */
function releaseCutoff(now = new Date()) {
    return new Date(now.getTime() - MIN_RELEASE_AGE_DAYS * DAY_MS);
}

/**
 * A cutoff handed from one job to another, so both judge the same instant.
 *
 * It can only be the rule's own cutoff or an earlier one: a later one would
 * shorten the wait, and an unreadable one would drop it.
 *
 * @param {string | undefined} raw an ISO time, or nothing for "now's cutoff"
 * @param {Date} now
 */
function parseCutoff(raw, now = new Date()) {
    const latest = releaseCutoff(now);
    if (raw === undefined || raw === '') return latest;
    const given = new Date(raw);
    if (Number.isNaN(given.getTime())) throw new Error(`unreadable release cutoff: ${raw}`);
    if (given.getTime() > latest.getTime()) {
        throw new Error(
            `release cutoff ${raw} is less than ${MIN_RELEASE_AGE_DAYS} days ago; the latest allowed is ${latest.toISOString()}`,
        );
    }
    return given;
}

/**
 * Was `version` published at or before `cutoff`? `null` when the registry
 * gives no readable time for it, which a caller must not read as yes.
 *
 * @param {Record<string, string> | undefined} time the registry document's `time` map
 */
function releasedBefore(time, version, cutoff) {
    const at = Date.parse(time?.[version] ?? '');
    if (Number.isNaN(at)) return null;
    return at <= cutoff.getTime();
}

/**
 * The last of `ascending` that is old enough to propose, or `undefined`.
 *
 * @param {string[]} ascending versions, oldest number first
 */
function newestReleasedBefore(ascending, time, cutoff) {
    return ascending.filter((v) => releasedBefore(time, v, cutoff) === true).at(-1);
}

/** `node_modules/a/node_modules/@s/b` → `@s/b`. */
function nameOfPath(p) {
    return p.slice(p.lastIndexOf('node_modules/') + 'node_modules/'.length);
}

/** The registry packages a lockfile resolves, one per folder. */
function resolvedPackages(lock) {
    return Object.entries(lock?.packages ?? {})
        // Bundled copies arrive inside their parent's tarball, so the parent's
        // age is theirs. Links and workspace folders are this repository's code.
        .filter(([p, meta]) => p.includes('node_modules/') && !meta.link && !meta.inBundle)
        .map(([p, meta]) => ({
            // `name` is written only when the folder and the package differ (an alias).
            name: meta.name ?? nameOfPath(p),
            version: meta.version,
            resolved: meta.resolved,
            integrity: meta.integrity,
        }));
}

/**
 * Every registry version `head` resolves that `base` did not, once each.
 *
 * A version `base` already had counts as introduced when its address or its
 * hash is no longer the one recorded, because then it is not the same
 * release. Writing one where `base` recorded none is not a change.
 *
 * @returns {{ name: string, version: string, resolved?: string, integrity?: string }[]}
 */
function introducedVersions(baseLock, headLock) {
    const base = new Map();
    for (const e of resolvedPackages(baseLock)) {
        const id = `${e.name}@${e.version}`;
        base.set(id, [...(base.get(id) ?? []), e]);
    }
    const unchanged = (before, after) => before === undefined || before === after;
    const out = new Map();
    for (const e of resolvedPackages(headLock)) {
        const id = `${e.name}@${e.version}`;
        const had = (base.get(id) ?? []).some(
            (b) => unchanged(b.resolved, e.resolved) && unchanged(b.integrity, e.integrity),
        );
        if (!had) out.set([id, e.resolved, e.integrity].join('|'), e);
    }
    return [...out.values()];
}

/**
 * Why an introduced version may not be proposed, or `null` when it may.
 *
 * @param {{ name: string, version: string, resolved?: string, integrity?: string }} entry
 * @param {Record<string, string> | undefined} time the registry's `time` map for `entry.name`
 */
function refusalOf(entry, time, cutoff) {
    if (!entry.resolved?.startsWith(REGISTRY)) {
        return `is not resolved from ${REGISTRY} (${entry.resolved ?? 'no address'})`;
    }
    if (!entry.integrity) return 'has no integrity hash in the lockfile';
    const old = releasedBefore(time, entry.version, cutoff);
    if (old === null) return 'has no readable publish time in the registry';
    if (!old) {
        return `was published ${time[entry.version]}, less than ${MIN_RELEASE_AGE_DAYS} days before this run`;
    }
    return null;
}

module.exports = {
    MIN_RELEASE_AGE_DAYS,
    REGISTRY,
    releaseCutoff,
    parseCutoff,
    releasedBefore,
    newestReleasedBefore,
    introducedVersions,
    refusalOf,
};
