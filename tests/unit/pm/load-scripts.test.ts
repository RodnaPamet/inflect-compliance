/**
 * The project module's load scripts (Islestone module H8): where they may be
 * pointed, whom they sign in as, and that their limits are the budgets the
 * nightly latency run enforces. The scripts themselves need k6 and a server;
 * the nightly `PM perf` workflow runs them.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import * as yaml from 'js-yaml';

import { checkProductionPmCalendarSync } from '@/lib/security/startup-pm-calendar-sync-check';
import { checkProductionPmFiles } from '@/lib/security/startup-pm-files-check';
import { checkProductionPmImports } from '@/lib/security/startup-pm-imports-check';
import { checkProductionPmIntakeEmail } from '@/lib/security/startup-pm-intake-email-check';
import { checkProductionPmSlack } from '@/lib/security/startup-pm-slack-check';

import { PM_PERF_PASSWORD } from '../../../scripts/pm-seed-scale/sign-in';
import { SHAPES } from '../../../scripts/pm-seed-scale/shapes';
import { limitOf, SEED_PASSWORD, SHAPES as LOAD_SHAPES, targetOf, thresholdsFor } from '../../load/lib/pm-target';
import { codeOf } from '../../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../../..');
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
const budgets = JSON.parse(read('scripts/pm-perf/budgets.json')) as { tolerance: number; scenarios: Record<string, { budgets: Record<string, { p95: number }> }> };
const SCRIPTS = readdirSync(path.join(ROOT, 'tests/load')).filter((f) => /^pm-.*\.js$/.test(f)).sort();
const codeOfScript = (file: string) => codeOf(read(`tests/load/${file}`));

describe('where a load script goes', () => {
    it('to this machine and the seeded workspace, as the one account the seed lets in', () => {
        expect(targetOf({})).toMatchObject({ baseUrl: 'http://localhost:3006', tenant: SHAPES['10k'].slug, email: `pm-perf+${SHAPES['10k'].slug}-0@example.invalid`, vus: 10 });
        expect(targetOf({ PM_LOAD_SHAPE: '100k', BASE_URL: 'http://127.0.0.1:3000/' })).toMatchObject({ baseUrl: 'http://127.0.0.1:3000', tenant: SHAPES['100k'].slug });
        expect(SEED_PASSWORD).toBe(PM_PERF_PASSWORD);
        // Nobody can hand it another workspace or another account.
        expect(targetOf({ LOAD_TEST_TENANT: 'acme', LOAD_TEST_EMAIL: 'a@example.com', LOAD_TEST_PASSWORD: 'x' })).toEqual(targetOf({})); // pragma: allowlist secret
    });

    it('to another host only when that host is named twice', () => {
        const staging = 'https://staging.example.com';
        expect(() => targetOf({ BASE_URL: staging })).toThrow(/refusing staging\.example\.com/);
        expect(() => targetOf({ BASE_URL: staging, PM_LOAD_HOST: 'other.example.com' })).toThrow(/refusing/);
        expect(targetOf({ BASE_URL: staging, PM_LOAD_HOST: 'staging.example.com' }).baseUrl).toBe(staging);
        // A host is read as a browser reads it: not what stands before an @ or in a path.
        for (const sly of ['http://localhost@staging.example.com', 'https://staging.example.com/?localhost', 'https://localhost.example.com', 'staging.example.com']) {
            expect(() => targetOf({ BASE_URL: sly })).toThrow();
        }
    });

    it('refuses a shape with no budget and a load that is none', () => {
        expect(() => targetOf({ PM_LOAD_SHAPE: 'mini' })).toThrow(/one of 10k, 100k/);
        for (const VUS of ['0', '-1', 'ten', '1.5']) expect(() => targetOf({ VUS })).toThrow(/VUS/);
        expect(() => targetOf({ THINK_SECONDS: 'x' })).toThrow(/THINK_SECONDS/);
    });
});

describe('what a load script holds', () => {
    it('is the budget with the budget file’s tolerance, for each shape', () => {
        expect(thresholdsFor(budgets, '10k', ['list-q'])).toEqual({
            'http_req_duration{endpoint:list-q}': [`p(95)<${Math.round(budgets.scenarios['list-q']!.budgets['10k']!.p95 * (1 + budgets.tolerance))}`],
            'http_req_failed{endpoint:list-q}': ['rate<0.01'],
            'checks{probe:list-q}': ['rate>0.99'],
        });
        expect(() => limitOf(budgets, '10k', 'nothing')).toThrow(/no p95/);
        for (const shape of LOAD_SHAPES) for (const id of Object.keys(budgets.scenarios)) expect(limitOf(budgets, shape, id)).toBeGreaterThan(0);
    });

    /** The scenarios a script has limits for, out of its `optionsFor(…)`. */
    const limited = (file: string) => {
        const code = codeOfScript(file);
        const ids = /optionsFor\((\w+|\[[^\]]*\])/.exec(code)![1]!;
        const list = ids.startsWith('[') ? ids : new RegExp(`${ids} = (\\[[^\\]]*\\])`).exec(code)![1]!;
        return [...list.matchAll(/'([\w-]+)'/g)].map((m) => m[1]!);
    };

    it.each(SCRIPTS)('%s has a limit for a budgeted scenario, and asks for each of them', (file) => {
        const ids = limited(file);
        expect(ids.length).toBeGreaterThan(0);
        expect(ids.filter((id) => !budgets.scenarios[id])).toEqual([]);
        // Named again where it is asked: k6 passes a limit that no request was tagged for.
        const body = codeOfScript(file).split('export default')[1]!;
        const named = file === 'pm-list.js' ? ids.filter((id) => body.includes(`'${id}':`)) : ids.filter((id) => body.includes(`'${id}'`));
        expect(named).toEqual(ids);
    });

    it('says in the README what the limits come to', () => {
        const row = (file: string) => read('tests/load/README.md').split('\n').find((l) => l.startsWith(`| \`${file}\``) && l.includes(' ms'))!;
        for (const file of SCRIPTS) {
            const told = [...row(file).matchAll(/(\d+) ms/g)].map((m) => Number(m[1]));
            const ids = file === 'pm-board.js' ? [...limited(file), 'board-load'] : limited(file);
            expect([file, told]).toEqual([file, [...new Set(ids.map((id) => limitOf(budgets, '10k', id)))]]);
        }
    });

    it('runs every night, each script, the one that writes last', () => {
        const scripts = /for script in ([\w ]+); do/.exec(read('.github/workflows/pm-perf.yml'))![1]!.split(' ');
        expect(scripts.map((s) => `pm-${s}.js`).sort()).toEqual(SCRIPTS);
        expect(SCRIPTS.filter((f) => /'(POST|PATCH|PUT|DELETE)'/.test(codeOfScript(f)))).toEqual([`pm-${scripts.at(-1)}.js`]);
    });

    it('searches files that night: closed, the route answers none without searching, and none is no measurement', () => {
        expect(read('.github/workflows/pm-perf.yml')).toContain("\n      PM_FILES: '1'\n");
        const demanding = read('scripts/pm-perf/run.mjs').split('\n').filter((l) => l.includes("some('hits'")).map((l) => /^\s+'?([\w-]+)'?: get\(/.exec(l)?.[1]);
        expect(demanding).toEqual(['search', 'search-files']);
    });

    it('starts that night: every production check on the module’s switches passes with the settings the workflow gives the app', () => {
        const { env } = (yaml.load(read('.github/workflows/pm-perf.yml')) as { jobs: { latency: { env: Record<string, string> } } }).jobs.latency;
        const night = { ...env, NODE_ENV: 'production' };
        const checks = [checkProductionPmFiles, checkProductionPmImports, checkProductionPmSlack, checkProductionPmCalendarSync, checkProductionPmIntakeEmail];
        expect(checks.map((check) => check(night))).toEqual(checks.map(() => ({ ok: true })));
        // The check that stopped the first run, with the switch alone.
        expect(checkProductionPmFiles({ NODE_ENV: 'production', PM_FILES: env.PM_FILES })).toMatchObject({ ok: false });
    });
});
