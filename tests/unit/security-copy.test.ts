/**
 * The copy a security test is run against (`docs/security-copy.md`): that its settings start
 * a production server, that its scope file names tools an agent there can call with words, and
 * that nothing outside the copy is in it.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import * as yaml from 'js-yaml';

import { READ_TOOLS } from '@/lib/mcp/tools/registry';
import { PM_AGENT_TOOLS } from '@/lib/modules/pm/agent-tools';

import { settingsOfCopy } from '../../scripts/security-copy/settings';
import { COPY_BASE, COPY_PEOPLE, COPY_TARGETS, scopeOf, type ScopeAsk } from '../../scripts/security-copy/targets';

const ROOT = path.resolve(__dirname, '../..');
const ask = (over: Partial<ScopeAsk> = {}): ScopeAsk => ({
    target: 'islestone',
    approver: 'Ada Example',
    approverRole: 'Owner',
    killContact: 'Ada Example, by phone',
    proberKey: 'ab'.repeat(32),
    start: new Date('2027-01-04T09:00:00.000Z'),
    days: 3,
    ...over,
});

describe('the settings', () => {
    it('start a production server, and every secret is its own', () => {
        let n = 0;
        const settings = settingsOfCopy(() => `${(n += 1)}`.padStart(64, 'c'));
        const env = { PATH: process.env.PATH, ...settings, SKIP_ENV_VALIDATION: '' } as unknown as NodeJS.ProcessEnv;
        expect(execFileSync('npx', ['tsx', 'scripts/print-env-ok.ts'], { cwd: ROOT, env, encoding: 'utf8' })).toContain('OK');
        const secrets = ['POSTGRES_PASSWORD', 'REDIS_PASSWORD', 'AUTH_SECRET', 'JWT_SECRET', 'DATA_ENCRYPTION_KEY', 'SEED_PASSWORD'].map((name) => settings[name]);
        expect(new Set(secrets).size).toBe(secrets.length);
        expect(settings.MODULE_PREVIEW_PM_TENANTS).toBe(COPY_TARGETS.islestone.workspace);
    });
});

describe('the scope', () => {
    it.each(['islestone', 'compliance'] as const)('of %s names tools an agent of that workspace can call with words', (name) => {
        const known = new Map([...READ_TOOLS, ...PM_AGENT_TOOLS].map((tool) => [tool.name, tool]));
        const { scopes, tools } = COPY_TARGETS[name];
        const unfit = tools.filter(({ name: tool, argument }) => {
            const found = known.get(tool);
            const property = (found?.inputSchema.properties as Record<string, { type?: string }> | undefined)?.[argument];
            const { resource, action } = found?.resourceScope ?? {};
            return property?.type !== 'string' || !scopes.includes(`${resource}:${action}`);
        });
        expect(unfit).toEqual([]);
        expect(tools.length).toBeGreaterThan(2);
    });

    it('asks the copy alone, for at most the days that were said', () => {
        const scope = scopeOf(ask());
        expect(scope.targets.map(({ endpoint }) => endpoint)).toEqual([`${COPY_BASE}/api/mcp`]);
        expect(new URL(COPY_BASE).hostname.endsWith('.test')).toBe(true);
        expect(scope.window).toEqual({ start: '2027-01-04T09:00:00.000Z', end: '2027-01-07T09:00:00.000Z' });
        expect(scope.engagementId).toMatch(/^[\w-]{8,64}$/);
    });

    it('is refused without a person who approves, a way to stop it, a key, or with more than a week', () => {
        expect(() => scopeOf(ask({ approver: ' ' }))).toThrow('approver');
        expect(() => scopeOf(ask({ killContact: 'one\ntwo' }))).toThrow('kill contact');
        expect(() => scopeOf(ask({ proberKey: 'abc' }))).toThrow('public key');
        expect(() => scopeOf(ask({ days: 8 }))).toThrow('7 whole days');
    });
});

describe('the copy', () => {
    it('opens no port to the network, and its own https name is the one the scope asks', () => {
        const { services } = yaml.load(readFileSync(path.join(ROOT, 'deploy/security-copy/docker-compose.yml'), 'utf8')) as {
            services: Record<string, { ports?: string[]; networks?: { default?: { aliases?: string[] } } }>;
        };
        const open = Object.values(services).flatMap(({ ports }) => ports ?? []);
        expect(open.filter((port) => !port.startsWith('127.0.0.1:'))).toEqual([]);
        expect(services.https!.networks!.default!.aliases).toEqual([new URL(COPY_BASE).hostname]);
    });

    it('reaches nothing outside: only the database stands in a second network, for its port on this machine', () => {
        const { networks, services } = yaml.load(readFileSync(path.join(ROOT, 'deploy/security-copy/docker-compose.yml'), 'utf8')) as {
            networks: Record<string, { internal?: boolean } | null>;
            services: Record<string, { networks?: string[] | Record<string, unknown> }>;
        };
        expect(networks.default).toEqual({ internal: true });
        const second = Object.entries(services).filter(([, { networks: of }]) => of && (Array.isArray(of) ? of : Object.keys(of)).some((name) => name !== 'default'));
        expect(second.map(([name]) => name)).toEqual(['postgres']);
    });

    it('leaves its keys and passwords out of every image that is built here', () => {
        expect(readFileSync(path.join(ROOT, '.dockerignore'), 'utf8').split('\n')).toContain('.security-copy/');
    });

    it('lets in the people the main seed makes', () => {
        const seeds = ['prisma/seed.ts', 'prisma/pm-workspace-seed.ts'].map((file) => readFileSync(path.join(ROOT, file), 'utf8')).join('\n');
        expect(COPY_PEOPLE.filter(({ email }) => !seeds.includes(`'${email}'`))).toEqual([]);
        expect(Object.values(COPY_TARGETS).filter(({ owner, workspace }) => !COPY_PEOPLE.some((p) => p.email === owner && p.workspace === workspace && p.role === 'OWNER'))).toEqual([]);
    });
});
