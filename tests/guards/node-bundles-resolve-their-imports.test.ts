/**
 * EVERY PROGRAM `scripts/build-worker.mjs` BUILDS CAN FIND WHAT IT IMPORTS.
 *
 * Those are the worker, the scheduler, the A2A gRPC listener, two container
 * health checks, and the scripts a container or an operator runs. Each is one
 * ES module with our own code inlined and every package left as an import. Node
 * looks those up when the program runs, by its own rules, which are stricter
 * than TypeScript's and Jest's: both find `next/server`, and Node does not,
 * because Next.js publishes no `exports` map and the file is `server.js`.
 *
 * On 2026-12-23 that took the gRPC listener down in production. A rate limit
 * was added to it from `rate-limit-middleware.ts`, which imports `next/server`
 * for its 429 response. It type-checked, its unit tests passed and its bundle
 * built; the container then exited with ERR_MODULE_NOT_FOUND on every start,
 * and nothing in CI starts it.
 *
 * WHAT THIS DOES NOT SHOW: that a program starts. It proves each import names a
 * file Node can run and the production image holds, and nothing about what the
 * file does.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { codeOf } from '../helpers/source-blocks';

const ROOT = path.join(__dirname, '..', '..');

interface Probed {
    program: string;
    imports: number;
    unloadable: { import: string; why: string; from: string[] }[];
}

function probe(programs: (string | { name: string; contents: string })[]): Probed[] {
    const out = execFileSync(
        process.execPath,
        ['tests/helpers/node-bundle-imports.mjs', JSON.stringify(programs)],
        { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
    );
    return JSON.parse(out) as Probed[];
}

const buildScript = codeOf(readFileSync(path.join(ROOT, 'scripts/build-worker.mjs'), 'utf8'));
const programs = [...buildScript.matchAll(/entryPoints:\s*\[\s*'([^']+)'\s*\]/g)].map((m) => m[1]);

describe('programs Node runs directly find every import', () => {
    it('reads every program the build script builds', () => {
        // An entry point written another way would leave the list short, and a
        // short list passes the check below without looking.
        const builds = buildScript.match(/\bbuild\(/g) ?? [];
        expect(programs).toHaveLength(builds.length);
        expect(programs).toEqual(
            expect.arrayContaining(['scripts/worker.ts', 'scripts/scheduler.ts', 'scripts/a2a-grpc.ts']),
        );
    });

    it('each import names a file the production image holds', () => {
        const probed = probe(programs);
        expect(probed.map((p) => p.program)).toEqual(programs);
        // Each of these programs uses at least one package or built-in: none
        // left is a probe that read nothing.
        expect(probed.filter((p) => p.imports === 0)).toEqual([]);
        expect(probed.filter((p) => p.unloadable.length > 0)).toEqual([]);
    }, 90_000);

    it('CONTROL: it sees what Node cannot find, cannot run, or the image leaves out', () => {
        const [bad, good] = probe([
            {
                name: 'bad',
                contents:
                    "import { NextResponse } from 'next/server'; import { build } from 'esbuild';" +
                    " import manifest from 'next/package.json'; console.log(NextResponse, build, manifest);",
            },
            { name: 'good', contents: "import { Queue } from 'bullmq'; import fs from 'node:fs'; console.log(Queue, fs);" },
        ]);
        expect(bad.unloadable.map((u) => [u.import, u.why])).toEqual([
            ['next/server', 'Node finds no such file'],
            ['esbuild', 'a development dependency, so not in the production image'],
            ['next/package.json', 'a file Node does not run'],
        ]);
        expect(good).toEqual({ program: 'good', imports: 2, unloadable: [] });
    }, 90_000);
});
