/**
 * A script that a workflow runs beside Redis has to end by itself.
 *
 * What a script writes through the app's usecases queues follow-ups and publishes
 * change notices. With REDIS_URL set that opens connections, and an open connection
 * keeps a Node process alive after its last line. The step then waits until the job's
 * time is up: the nightly "PM latency" job seeded its data in three minutes, waited
 * for an hour and more, was cancelled, and had never measured anything when that was
 * found (27 December 2026, three nights in a row). Locally, without Redis, the same
 * script ended at once.
 *
 * So every TypeScript entry point that a job with REDIS_URL runs, and that uses the
 * app's own code, either closes both connections or ends with `process.exit`.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

const ROOT = path.resolve(__dirname, '../..');
const WORKFLOWS = path.join(ROOT, '.github/workflows');

interface Step {
    name?: string;
    run?: string;
    env?: Record<string, unknown>;
}
interface Workflow {
    env?: Record<string, unknown>;
    jobs?: Record<string, { env?: Record<string, unknown>; steps?: Step[] }>;
}

const packageScripts = (JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8')) as { scripts: Record<string, string> }).scripts;

/** The TypeScript files a step starts, by `npx tsx <file>` or through a script of package.json. */
function entryPoints(run: string): string[] {
    const files: string[] = [];
    for (const [, script, file] of run.matchAll(/npm run (?:-s |--silent )?([\w:-]+)|npx tsx ([\w./-]+\.ts)\b/g)) {
        if (file) files.push(file);
        else files.push(...[...(packageScripts[script!] ?? '').matchAll(/\btsx (?:--\S+ )*([\w./-]+\.ts)\b/g)].map((m) => m[1]!));
    }
    return files;
}

const besideRedis = new Map<string, string>();
for (const file of fs.readdirSync(WORKFLOWS).filter((f) => f.endsWith('.yml'))) {
    const workflow = yaml.load(fs.readFileSync(path.join(WORKFLOWS, file), 'utf-8')) as Workflow;
    for (const [name, job] of Object.entries(workflow.jobs ?? {})) {
        for (const step of job.steps ?? []) {
            if (!('REDIS_URL' in { ...workflow.env, ...job.env, ...step.env })) continue;
            for (const entry of entryPoints(step.run ?? '')) besideRedis.set(entry, `${file}, job ${name}, "${step.name ?? ''}"`);
        }
    }
}

/** Whether a script that uses the app's code lets go of what keeps it alive. */
function ends(source: string): boolean {
    if (!source.includes("from '@/")) return true;
    return source.includes('process.exit(') || (source.includes('await closeQueue()') && source.includes('await disconnectRedis()'));
}

describe('scripts that a workflow runs beside Redis', () => {
    it('are found, both ways a step can start one', () => {
        // The seed of the end-to-end tests by its package script, and garak's by its file.
        expect([...besideRedis.keys()]).toEqual(expect.arrayContaining(['prisma/seed.ts', 'scripts/pm-seed-scale/seed.ts', 'scripts/garak-seed-agent.ts']));
        expect(besideRedis.size).toBeGreaterThanOrEqual(10);
    });

    it('close their connections, or end with process.exit', () => {
        const waiting = [...besideRedis].filter(([entry]) => !ends(fs.readFileSync(path.join(ROOT, entry), 'utf-8')));
        expect(waiting.map(([entry, where]) => `${entry} (${where})`)).toEqual([]);
    });

    it('knows a script that would wait for ever', () => {
        const waits = "import { prisma } from '@/lib/prisma';\nmain().finally(() => void prisma.$disconnect());\n";
        expect(ends(waits)).toBe(false);
        expect(ends(waits.replace('void prisma.$disconnect()', '{ await closeQueue(); await disconnectRedis(); }'))).toBe(true);
        expect(ends("import * as fs from 'fs';\n")).toBe(true);
    });
});
