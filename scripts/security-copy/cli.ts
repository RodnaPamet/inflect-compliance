/**
 * The copy of the product that a security test is run against (`docs/security-copy.md`).
 *
 *   npm run security-copy -- env      the copy's own secrets, made once
 *   npm run security-copy -- seed     its workspaces, people, agents and keys
 *   npm run security-copy -- scope …  the scope file, for a person to read and sign
 *
 * Everything it writes stands in `.security-copy/`, which git ignores: secrets of a copy on
 * one machine, thrown away with it. It never reads `.env.prod` and never signs anything.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { settingsOfCopy } from './settings';
import { COPY_BASE, COPY_PEOPLE, COPY_TARGETS, scopeOf, type CopyTargetName } from './targets';

const ROOT = path.resolve(__dirname, '../..');
const FOLDER = path.join(ROOT, '.security-copy');
const ENV_FILE = path.join(FOLDER, 'env');
/** `ports` of `deploy/security-copy/docker-compose.yml`: on this machine only. */
const DATABASE_PORT = 5438;

const usage = (why: string): never => {
    console.error(`${why}\nusage: npm run security-copy -- env | seed | scope (docs/security-copy.md)`);
    process.exit(2);
};

function makeEnv(): void {
    mkdirSync(FOLDER, { recursive: true, mode: 0o700 });
    const values = settingsOfCopy(() => randomBytes(32).toString('hex'));
    const text = `${Object.entries(values).map(([name, value]) => `${name}=${value}`).join('\n')}\n`;
    try {
        // `wx`: made only if it is not there, in one step, so two starts never write over each other's secrets.
        writeFileSync(ENV_FILE, text, { mode: 0o600, flag: 'wx' });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        return console.info('.security-copy/env stands already; remove the folder to begin anew.');
    }
    console.info('.security-copy/env written. The people of the copy sign in with its SEED_PASSWORD.');
}

const readEnv = (): Record<string, string> =>
    Object.fromEntries(
        readFileSync(ENV_FILE, 'utf8')
            .split('\n')
            .filter((line) => line.includes('='))
            .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    );

function seed(): void {
    if (!existsSync(ENV_FILE)) usage('First: npm run security-copy -- env, and start the copy.');
    const values = readEnv();
    const url = `postgresql://inflect:${values.POSTGRES_PASSWORD}@127.0.0.1:${DATABASE_PORT}/inflect?schema=public`;
    // From this machine, not from a container: another address, and not `production`, which both seeds refuse.
    const env: NodeJS.ProcessEnv = { ...process.env, ...values, NODE_ENV: 'development', DATABASE_URL: url, DIRECT_DATABASE_URL: url, REDIS_URL: '', SKIP_ENV_VALIDATION: '1' };
    for (const args of [['prisma/seed.ts'], ['scripts/security-copy/agents.ts', FOLDER]]) {
        const run = spawnSync('npx', ['tsx', ...args], { cwd: ROOT, env, stdio: 'inherit' });
        if (run.status !== 0) process.exit(run.status ?? 1);
    }
    writeFileSync(path.join(FOLDER, 'people.json'), `${JSON.stringify({ address: COPY_BASE, password: values.SEED_PASSWORD, people: COPY_PEOPLE }, null, 2)}\n`, { mode: 0o600 });
    console.info('people.json: who may sign in to the copy, where and as what.');
}

function scope(argv: string[]): void {
    const { values } = parseArgs({
        args: argv,
        options: {
            target: { type: 'string', default: 'islestone' },
            approver: { type: 'string' },
            role: { type: 'string' },
            stop: { type: 'string' },
            'prober-key': { type: 'string' },
            days: { type: 'string', default: '3' },
        },
    });
    const { target, approver, role, stop } = values;
    const proberKey = values['prober-key'];
    if (!(target! in COPY_TARGETS)) usage(`--target is one of ${Object.keys(COPY_TARGETS).join(', ')}`);
    if (!approver || !role || !stop || !proberKey) return usage('scope needs --approver "Name", --role "…", --stop "who stops the run, and how" and --prober-key <public key>');
    const file = path.join(FOLDER, `scope.${target}.json`);
    mkdirSync(FOLDER, { recursive: true, mode: 0o700 });
    writeFileSync(
        file,
        `${JSON.stringify(scopeOf({ target: target as CopyTargetName, approver, approverRole: role, killContact: stop, proberKey, start: new Date(), days: Number(values.days) }), null, 2)}\n`,
    );
    console.info(`${path.relative(ROOT, file)} written. Read it, then sign it with your own key: docs/security-copy.md, step 4.`);
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'env') makeEnv();
else if (command === 'seed') seed();
else if (command === 'scope') scope(rest);
else usage(command ? `No command "${command}".` : 'Which command?');
