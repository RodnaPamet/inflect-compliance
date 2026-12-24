/**
 * Scripts a person runs by hand check what they are pointed at before they
 * write.
 *
 * `add-test-user` gives three accounts a well-known password, so it takes a
 * loopback database only. The encryption backfills write ciphertext every
 * later read depends on, so `--execute` needs the deployment's own key: with
 * `DATA_ENCRYPTION_KEY` missing they would fall back to the development key.
 *
 * The scripts are RUN, because the check only matters if it comes before the
 * first query. Nothing listens on the database address they are given, so a
 * script that gets past the check reports a failed query instead of writing.
 */
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';

import { DEV_FALLBACK_DATA_ENCRYPTION_KEY } from '@/lib/security/encryption-constants';

import { assertLoopbackDatabase, assertWriteKey } from '../../../scripts/lib/write-target';

const ROOT = path.resolve(__dirname, '../../..');
const NOBODY_LISTENS = 'postgresql://u:p@127.0.0.1:1/x'; // pragma: allowlist secret
const OFF_LOOPBACK = 'postgresql://u:p@db.invalid:5432/x'; // pragma: allowlist secret
const OWN_KEY = 'a-key-of-the-deployment-itself-0123456789';

function run(script: string, args: string[], overrides: Record<string, string>) {
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: 'development',
        DATABASE_URL: NOBODY_LISTENS,
        DIRECT_DATABASE_URL: '',
        DATA_ENCRYPTION_KEY: '',
        ...overrides,
    };
    const r = spawnSync(process.execPath, [require.resolve('tsx/cli'), path.join(ROOT, 'scripts', script), ...args], {
        cwd: ROOT,
        env,
        encoding: 'utf8',
    });
    return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}

describe('the backfills, run', () => {
    jest.setTimeout(60_000);

    it.each([
        ['generate-tenant-deks.ts', ['--execute']],
        ['encrypt-existing-data.ts', ['--execute', '--models', 'Risk']],
        ['backfill-token-encryption.ts', ['--execute']],
    ])('%s --execute stops before its first query without the deployment\'s key', (script, args) => {
        const { status, output } = run(script, args, {});
        expect(output).toContain('--allow-dev-key');
        expect(output).not.toContain("Can't reach database server");
        expect(status).toBeGreaterThan(0);
    });

    it.each([
        ['generate-tenant-deks.ts', ['--execute', '--allow-dev-key']],
        ['encrypt-existing-data.ts', ['--execute', '--allow-dev-key', '--models', 'Risk']],
        ['backfill-token-encryption.ts', ['--execute', '--allow-dev-key']],
    ])('%s --execute --allow-dev-key goes on to the database', (script, args) => {
        const { status, output } = run(script, args, {});
        expect(output).toContain("Can't reach database server");
        expect(status).toBe(1);
    });
});

describe('add-test-user, run', () => {
    it('stops before its first query when the database is not on loopback', () => {
        const { status, output } = run('add-test-user.ts', [], { DATABASE_URL: OFF_LOOPBACK });
        expect(output).toContain('add-test-user refuses DATABASE_URL on host "db.invalid"');
        expect(output).not.toContain("Can't reach database server");
        expect(status).toBe(1);
    }, 60_000);
});

describe('assertWriteKey', () => {
    const env = (key?: string) => ({ NODE_ENV: 'development', DATA_ENCRYPTION_KEY: key }) as NodeJS.ProcessEnv;

    it.each([
        ['no key', undefined],
        ['an empty key', ''],
        ['a key too short to be used', 'x'.repeat(31)],
        ['the development key itself', DEV_FALLBACK_DATA_ENCRYPTION_KEY],
    ])('refuses --execute with %s', (_label, key) => {
        expect(() => assertWriteKey(['--execute'], env(key))).toThrow(/development key/);
        expect(() => assertWriteKey(['--execute', '--allow-dev-key'], env(key))).not.toThrow();
        // A dry run writes nothing, and it is how the scope is read first.
        expect(() => assertWriteKey([], env(key))).not.toThrow();
    });

    it('lets --execute through with a key of the deployment\'s own', () => {
        expect(() => assertWriteKey(['--execute'], env(OWN_KEY))).not.toThrow();
    });
});

describe('assertLoopbackDatabase', () => {
    const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;

    it.each(['localhost', '127.0.0.1', '[::1]'])('takes a database on %s', (host) => {
        expect(() => assertLoopbackDatabase('x', env({ DATABASE_URL: `postgresql://u@${host}:5432/x` }))).not.toThrow();
    });

    it('checks every database URL the process holds', () => {
        expect(() =>
            assertLoopbackDatabase('x', env({ DATABASE_URL: NOBODY_LISTENS, DIRECT_DATABASE_URL: OFF_LOOPBACK })),
        ).toThrow(/DIRECT_DATABASE_URL on host "db\.invalid"/);
    });

    it('refuses production, a missing URL and one it cannot read', () => {
        expect(() => assertLoopbackDatabase('x', env({ NODE_ENV: 'production', DATABASE_URL: NOBODY_LISTENS }))).toThrow(/production/);
        expect(() => assertLoopbackDatabase('x', env({}))).toThrow(/needs DATABASE_URL/);
        expect(() => assertLoopbackDatabase('x', env({ DATABASE_URL: 'not a url' }))).toThrow(/not a URL/);
    });
});
