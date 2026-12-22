/**
 * Every package a lockfile installs carries the hash of its own release.
 *
 * `npm ci` compares a download with the `integrity` its lockfile entry
 * records. An entry without one installs whatever is served for that name and
 * version, and an entry whose `resolved` names something else installs that
 * instead. Both fields are optional to npm, and neither comes back on its own:
 * npm keeps an entry as it finds it, and a lockfile rebuilt beside an existing
 * `node_modules` takes over entries that never had them.
 *
 * So the rule covers every lockfile in git and every entry `npm ci` downloads:
 * a SHA-512, and the address of exactly that package at exactly that version.
 *
 * If this fails, put back `package-lock.json` from `main`, delete
 * `node_modules`, run `npm ci`, and make the change again.
 *
 * Companion: `deterministic-install.test.ts` (which command installs). See
 * `docs/dependency-policy.md`.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';

interface LockEntry {
    name?: string;
    version?: string;
    resolved?: string;
    integrity?: string;
    link?: boolean;
    inBundle?: boolean;
    bundleDependencies?: unknown;
}
type LockPackages = Record<string, LockEntry>;

const FOLDER = 'node_modules/';
const SHA512 = /^sha512-[A-Za-z0-9+/]{86}==$/;

/** Packages that come from somewhere other than the registry, with the address of a release. */
const OTHER_SOURCES: Record<string, (version: string) => string> = {
    // Inflect's own contract with the scanner, published as a GitHub release file.
    '@rodnapamet/scanent-contract': (version) =>
        `https://github.com/RodnaPamet/scanent/releases/download/v${version}/rodnapamet-scanent-contract-${version}.tgz`,
};

/** `node_modules/a/node_modules/@s/b` is `@s/b`, unless the entry says it is an alias. */
function packageName(at: string, entry: LockEntry): string {
    return entry.name ?? at.slice(at.lastIndexOf(FOLDER) + FOLDER.length);
}

function releaseAddress(name: string, version: string): string {
    const other = OTHER_SOURCES[name];
    if (other) return other(version);
    // A package may spell its own version with a leading `v`; the registry does not.
    const file = `${name.split('/').pop()}-${version.replace(/^v/, '')}.tgz`;
    return `https://registry.npmjs.org/${name}/-/${file}`;
}

/** Does a folder above this one ship its dependencies inside its own tarball? */
function arrivesInABundle(at: string, packages: LockPackages): boolean {
    for (let cut = at.lastIndexOf(`/${FOLDER}`); cut > 0; cut = at.lastIndexOf(`/${FOLDER}`, cut - 1)) {
        if (packages[at.slice(0, cut)]?.bundleDependencies) return true;
    }
    return false;
}

/** Why `npm ci` could not check this entry's download, or null when it can. */
function refusalOf(at: string, entry: LockEntry, packages: LockPackages): string | null {
    if (entry.link) {
        // A workspace: the folder is this repository's own code.
        return entry.resolved !== undefined && packages[entry.resolved] ? null : 'is a link to no workspace';
    }
    if (entry.inBundle) {
        return arrivesInABundle(at, packages) ? null : 'claims to be bundled, by a parent that bundles nothing';
    }
    if (!entry.integrity) return 'has no integrity hash';
    if (!SHA512.test(entry.integrity)) return `has a hash that is not one SHA-512 (${entry.integrity})`;
    const address = releaseAddress(packageName(at, entry), entry.version ?? '');
    return entry.resolved === address ? null : `is not resolved from ${address} (${entry.resolved ?? 'no address'})`;
}

function installed(packages: LockPackages): [string, LockEntry][] {
    // The root and the workspace folders are this repository's own code.
    return Object.entries(packages).filter(([at]) => at.includes(FOLDER));
}

function refusals(packages: LockPackages): string[] {
    return installed(packages).flatMap(([at, entry]) => {
        const why = refusalOf(at, entry, packages);
        return why === null ? [] : [`${at}@${entry.version} ${why}`];
    });
}

const lockfiles = repoRelativeFiles()
    .filter((rel) => ['package-lock.json', 'npm-shrinkwrap.json'].includes(path.basename(rel)))
    .map((rel) => {
        const lock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')) as {
            lockfileVersion?: number;
            packages?: LockPackages;
        };
        return { rel, version: lock.lockfileVersion, packages: lock.packages ?? {} };
    });

describe('every package a lockfile installs carries the hash of its own release', () => {
    it('reads the lockfiles, in the format whose entries it judges', () => {
        expect(lockfiles.map((l) => l.rel)).toEqual(
            expect.arrayContaining(['package-lock.json', 'site/package-lock.json']),
        );
        for (const { packages, version } of lockfiles) {
            expect(version).toBe(3);
            expect(installed(packages).length).toBeGreaterThan(100);
        }
    });

    it.each(lockfiles)('$rel', ({ packages }) => {
        expect(refusals(packages)).toEqual([]);
    });

    it('lists no other source that nothing installs from', () => {
        const names = new Set(
            lockfiles.flatMap(({ packages }) => installed(packages).map(([at, entry]) => packageName(at, entry))),
        );
        expect(Object.keys(OTHER_SOURCES).filter((name) => !names.has(name))).toEqual([]);
    });
});

describe('what the rule refuses', () => {
    const integrity = `sha512-${'A'.repeat(86)}==`;
    const at = 'node_modules/@s/a';
    const good: LockEntry = {
        version: '1.2.3',
        resolved: 'https://registry.npmjs.org/@s/a/-/a-1.2.3.tgz',
        integrity,
    };
    const judge = (entry: LockEntry, rest: LockPackages = {}, where = at) =>
        refusals({ ...rest, [where]: entry }).filter((line) => line.startsWith(`${where}@`));

    it.each<[string, LockEntry]>([
        ['a registry release', good],
        ['an alias, by the name it stands for', {
            ...good,
            name: 'b',
            resolved: 'https://registry.npmjs.org/b/-/b-1.2.3.tgz',
        }],
        ['a version its author spelled with a v', { ...good, version: 'v1.2.3' }],
    ])('accepts %s', (_what, entry) => {
        expect(judge(entry)).toEqual([]);
    });

    it.each<[string, LockEntry]>([
        ['an entry with no hash', { ...good, integrity: undefined }],
        ['an entry with neither field', { version: '1.2.3' }],
        ['an entry with no address', { ...good, resolved: undefined }],
        ['a weaker hash', { ...good, integrity: 'sha1-qUwiJOvKwEeCoNkDVSHyRzW37JI=' }],
        ['another host', { ...good, resolved: 'https://registry.example/@s/a/-/a-1.2.3.tgz' }],
        ['another package', { ...good, resolved: 'https://registry.npmjs.org/@s/b/-/b-1.2.3.tgz' }],
        ['another version', { ...good, resolved: 'https://registry.npmjs.org/@s/a/-/a-1.2.4.tgz' }],
        ['a git address', { ...good, resolved: 'git+ssh://git@github.com/s/a.git#0000000' }],
        ['a link to a folder that is no workspace', { link: true, resolved: '../elsewhere' }],
        ['a bundled copy whose parents bundle nothing', { version: '1.2.3', inBundle: true }],
    ])('refuses %s', (_what, entry) => {
        expect(judge(entry)).toHaveLength(1);
    });

    it('takes a bundled copy at any depth under the package that ships it, and a workspace link', () => {
        const parent: LockPackages = { 'node_modules/p': { ...good, bundleDependencies: ['x'] } };
        const deep = 'node_modules/p/node_modules/x/node_modules/y';
        expect(judge({ version: '1.0.0', inBundle: true }, parent, deep)).toEqual([]);
        expect(judge({ link: true, resolved: 'packages/ui' }, { 'packages/ui': { version: '0.0.1' } })).toEqual([]);
    });
});
