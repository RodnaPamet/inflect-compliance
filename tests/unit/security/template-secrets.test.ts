/**
 * A production process refuses a secret published in this repository's own
 * environment templates. The published values are read from the template files,
 * so a placeholder added to one tomorrow is covered or fails here.
 */
import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { NextRequest } from 'next/server';

import {
    isTemplateSecret,
    templatePasswordRefusal,
    templateSecretRefusal,
} from '@/lib/security/template-secrets';
import { register } from '@/instrumentation';
import { POST } from '@/app/api/staging/seed/route';
import { REPO_ROOT, repoRelativeFiles } from '../../helpers/repo-files';

const PROD = { NODE_ENV: 'production' } as NodeJS.ProcessEnv;

/** Every non-empty value the tracked templates publish for `names`. */
function published(names: string): { file: string; name: string; value: string }[] {
    const line = new RegExp(`^#?\\s*(${names})=["']?([^"'\\s#]+)`, 'gm');
    return repoRelativeFiles()
        .filter((f) => /(?:^|\/)\.env[^/]*\.example$/.test(f))
        .flatMap((file) =>
            [...fs.readFileSync(path.join(REPO_ROOT, file), 'utf8').matchAll(line)].map((m) => ({
                file,
                name: m[1],
                value: m[2],
            })),
        );
}

const secrets = published('AUTH_SECRET|JWT_SECRET');
const passwords = published('POSTGRES_PASSWORD|REDIS_PASSWORD');
const redisUrls = published('REDIS_URL').filter((u) => new URL(u.value).password !== '');

describe('values published in the environment templates', () => {
    it('finds the templates it is about', () => {
        expect(new Set(secrets.map((s) => s.file)).size).toBeGreaterThanOrEqual(4);
        expect(passwords.length).toBeGreaterThanOrEqual(3);
        expect(redisUrls.length).toBeGreaterThanOrEqual(1);
    });

    it.each(secrets)('refuses $name from $file in production', ({ name, value }) => {
        const refusal = templateSecretRefusal(name, value, PROD);
        expect(refusal).toContain(name);
        expect(refusal).toContain('openssl rand');
        expect(refusal).not.toContain(value);
    });

    it.each(passwords)('refuses a URL carrying $name from $file', ({ value }) => {
        const refusal = templatePasswordRefusal('DATABASE_URL', `postgresql://u:${value}@db:5432/x`, PROD);
        expect(refusal).toContain('DATABASE_URL');
        expect(refusal).not.toContain(value);
    });

    it.each(redisUrls)('refuses the REDIS_URL from $file', ({ value }) => {
        expect(templatePasswordRefusal('REDIS_URL', value, PROD)).toContain('REDIS_URL');
    });

    it('reads a percent-encoded password and tolerates one that is not decodable', () => {
        expect(templatePasswordRefusal('REDIS_URL', 'redis://:CHANGE%5FME@h:6379', PROD)).toBeDefined();
        expect(templatePasswordRefusal('REDIS_URL', 'redis://:50%zz@h:6379', PROD)).toBeUndefined();
        expect(templatePasswordRefusal('REDIS_URL', 'not a url', PROD)).toBeUndefined();
        expect(templatePasswordRefusal('REDIS_URL', undefined, PROD)).toBeUndefined();
    });

    it('never matches a generated value', () => {
        for (let i = 0; i < 20_000; i++) {
            const bytes = randomBytes(32);
            expect(isTemplateSecret(bytes.toString('base64'))).toBe(false);
            expect(isTemplateSecret(bytes.toString('hex'))).toBe(false);
        }
        // The words count only where a template puts them: at the start.
        expect(isTemplateSecret('kq7-change-me-not-9f2c1a')).toBe(false);
    });

    it('leaves development, test and the CI harnesses alone', () => {
        const value = secrets[0].value;
        const envs: Record<string, string>[] = [
            { NODE_ENV: 'development' },
            { NODE_ENV: 'test' },
            // `next start` forces NODE_ENV=production on both harnesses.
            { NODE_ENV: 'production', NEXT_TEST_MODE: '1' },
            { NODE_ENV: 'production', SYNTHETIC_TEST_HARNESS: '1' },
        ];
        for (const env of envs) {
            expect(templateSecretRefusal('AUTH_SECRET', value, env as NodeJS.ProcessEnv)).toBeUndefined();
        }
    });
});

describe('the environment schema', () => {
    const good = {
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:s0me-password@localhost:5432/db',
        NEXTAUTH_URL: 'http://localhost:3000',
        AUTH_URL: 'http://localhost:3000',
        AUTH_SECRET: randomBytes(32).toString('base64'),
        JWT_SECRET: randomBytes(32).toString('base64'),
        GOOGLE_CLIENT_ID: 'google-client-id',
        GOOGLE_CLIENT_SECRET: 'google-secret',
        MICROSOFT_CLIENT_ID: 'ms-client-id',
        MICROSOFT_CLIENT_SECRET: 'ms-secret',
        UPLOAD_DIR: '/tmp/uploads',
        DATA_ENCRYPTION_KEY: randomBytes(48).toString('base64'),
        REDIS_URL: 'redis://:devpass@localhost:6379',
        STORAGE_PROVIDER: 'local',
    };

    function boot(overrides: Record<string, string>): { ok: boolean; error: string } {
        const env: Record<string, string | undefined> = {
            ...process.env,
            DIRECT_DATABASE_URL: '',
            DATABASE_READ_URL: '',
            ...good,
            ...overrides,
            SKIP_ENV_VALIDATION: '',
        };
        try {
            execSync('npx tsx scripts/print-env-ok.ts', {
                cwd: REPO_ROOT,
                env: env as NodeJS.ProcessEnv,
                stdio: 'pipe',
            });
            return { ok: true, error: '' };
        } catch (err) {
            return { ok: false, error: String((err as { stderr?: Buffer }).stderr ?? err) };
        }
    }

    it('boots on generated values', () => {
        expect(boot({})).toEqual({ ok: true, error: '' });
    });

    it('names every variable still holding a published value, and prints none of them', () => {
        const published = {
            AUTH_SECRET: secrets.find((s) => s.name === 'AUTH_SECRET')!.value,
            JWT_SECRET: secrets.find((s) => s.name === 'JWT_SECRET')!.value,
            DATABASE_URL: 'postgresql://u:CHANGE_ME_STRONG_PASSWORD@db:5432/x',
            DIRECT_DATABASE_URL: 'postgresql://u:CHANGE_ME_STRONG_PASSWORD@db:5432/x',
            DATABASE_READ_URL: 'postgresql://u:CHANGE_ME_STRONG_PASSWORD@db:5432/x',
            REDIS_URL: 'redis://:change-me@redis:6379',
        };
        const { ok, error } = boot(published);
        expect(ok).toBe(false);
        for (const [name, value] of Object.entries(published)) {
            expect(error).toMatch(new RegExp(`${name} (?:is still|still carries)`));
            expect(error).not.toContain(value);
        }
        expect(error).not.toMatch(/CHANGE_ME_STRONG_PASSWORD|change-me/);
    });
});

describe('the web startup hook, which still runs when schema validation is skipped', () => {
    const saved = { ...process.env };
    afterEach(() => {
        process.env = { ...saved };
        jest.restoreAllMocks();
    });

    it('exits before serving with a published AUTH_SECRET, naming it and not its value', async () => {
        const value = secrets[0].value;
        process.env = {
            ...saved,
            NEXT_RUNTIME: 'nodejs',
            NODE_ENV: 'production',
            REDIS_URL: 'redis://:devpass@localhost:6379',
            AUTH_TEST_MODE: '',
            NEXT_TEST_MODE: '',
            SYNTHETIC_TEST_HARNESS: '',
            AUTH_SECRET: value,
        };
        jest.spyOn(process, 'exit').mockImplementation((code) => {
            throw new Error(`exit ${code}`);
        });
        const printed = jest.spyOn(console, 'error').mockImplementation(() => undefined);

        await expect(register()).rejects.toThrow('exit 1');
        const line = String(printed.mock.calls[0][0]);
        expect(line).toContain('[startup] FATAL: AUTH_SECRET');
        expect(line).not.toContain(value);
    });
});

describe('the staging seed route', () => {
    const saved = { ...process.env };
    afterEach(() => {
        process.env = { ...saved };
    });

    it('is closed while its token is the published one, even to a caller who sends it', async () => {
        const [seed] = published('STAGING_SEED_TOKEN');
        process.env = { ...saved, NODE_ENV: 'test', STAGING_SEED_TOKEN: seed.value };
        const res = await POST(
            new NextRequest('http://staging.example/api/staging/seed', {
                method: 'POST',
                headers: { 'x-seed-token': seed.value },
            }),
        );
        expect(res.status).toBe(503);
    });
});
