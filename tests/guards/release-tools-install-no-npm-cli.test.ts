/**
 * The release tools install no npm CLI, and the release still writes the version.
 *
 * `semantic-release` depends on `@semantic-release/npm`, and that plugin on the
 * whole npm CLI, whose own dependencies are packed inside its tarball. An advisory
 * against one of those copies cannot be fixed from this repository, because
 * `overrides` cannot rewrite a packed copy. So `packages/semantic-release-npm-unused`
 * stands in for the plugin, and `.releaserc.json` runs `npm version` itself, with
 * the npm that comes with Node.
 *
 * Two ways this undoes itself, and neither turns another check red:
 *
 *   • The stand-in's version leaves the range `semantic-release` asks for. npm
 *     then installs the registry's plugin again, and the npm CLI with it.
 *   • The `npm version` step is dropped or moved below `@semantic-release/git`.
 *     Releases still run, and commit a `package.json` that names the old version.
 *     No job runs a release before `main`, so it would show only there.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const readJson = <T>(rel: string): T =>
    JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8')) as T;

const PLUGIN = '@semantic-release/npm';
const STAND_IN = 'packages/semantic-release-npm-unused';

interface LockEntry {
    resolved?: string;
    link?: boolean;
    version?: string;
}
type Plugin = string | [string, Record<string, unknown>];

const lock = readJson<{ packages: Record<string, LockEntry> }>('package-lock.json').packages;
const plugins = readJson<{ plugins: Plugin[] }>('.releaserc.json').plugins.map((p) =>
    typeof p === 'string' ? { name: p, options: {} } : { name: p[0], options: p[1] },
);

describe('the release tools install no npm CLI', () => {
    it('semantic-release itself is in the lockfile, so the absences below mean something', () => {
        expect(lock['node_modules/semantic-release']?.version).toMatch(/^\d+\./);
    });

    it('no copy of npm is installed, at any depth', () => {
        const copies = Object.keys(lock).filter((p) => /(^|\/)node_modules\/npm$/.test(p));
        expect(copies).toEqual([]);
    });

    it('every resolution of the plugin is the stand-in', () => {
        const resolutions = Object.entries(lock)
            .filter(([p]) => p.endsWith(`node_modules/${PLUGIN}`))
            .map(([p, e]) => ({ path: p, resolved: e.resolved, link: e.link }));
        expect(resolutions).toEqual([
            { path: `node_modules/${PLUGIN}`, resolved: STAND_IN, link: true },
        ]);
        expect(readJson<{ name: string }>(`${STAND_IN}/package.json`).name).toBe(PLUGIN);
    });
});

describe('the release still writes the version it commits', () => {
    const versionStep = plugins.findIndex(
        (p) =>
            p.name === '@semantic-release/exec' &&
            typeof p.options.prepareCmd === 'string' &&
            p.options.prepareCmd.startsWith('npm version ${nextRelease.version} '),
    );
    const git = plugins.findIndex((p) => p.name === '@semantic-release/git');

    it('names no plugin that is not installed', () => {
        expect(plugins.map((p) => p.name)).not.toContain(PLUGIN);
    });

    it('runs `npm version` without a commit or a tag of its own', () => {
        expect(versionStep).toBeGreaterThanOrEqual(0);
        // `@semantic-release/git` makes the commit and semantic-release the tag.
        // Without the first flag npm makes both, before the changelog is in.
        expect(plugins[versionStep].options.prepareCmd).toContain('--no-git-tag-version');
    });

    it('runs it before the step that commits both files', () => {
        expect(git).toBeGreaterThan(versionStep);
        expect(plugins[git].options.assets).toEqual(
            expect.arrayContaining(['package.json', 'package-lock.json']),
        );
    });
});
