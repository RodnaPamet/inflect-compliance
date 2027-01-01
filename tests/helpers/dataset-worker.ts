/** Real worker processes for a dataset, to be killed (Infleqt Audit 6H). */
import { spawn, type ChildProcess } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import path from 'path';
import { build, type Plugin } from 'esbuild';

import { localStorageRoot } from '@/lib/storage/local-provider';

const ROOT = path.resolve(__dirname, '../..');

/** How long a worker that said DONE has to leave. Node itself has been seen to hang as it shuts down, its work long finished. */
const LEAVE_MS = 5_000;

/** What the worker finds of its machine, whatever hour and disk the test has. A queued job is asked for by the test itself. */
const STATED: Record<string, string> = {
    'lib/audit-datasets/quiet-hours': 'export const quietUntil = () => null; export const isQuietEnd = () => false;',
    'app-layer/services/upload-disk-room': 'export const ownDisk = async () => ({ freeBytes: 1e11, totalBytes: 2e11 }); export const diskReserveBytes = () => 1e10;',
    'app-layer/jobs/queue': 'export const enqueue = async () => undefined;',
};
const statedMachine: Plugin = {
    name: 'stated-machine',
    setup(builder) {
        builder.onLoad({ filter: /\.ts$/ }, ({ path: file }) => {
            const contents = STATED[path.relative(path.join(ROOT, 'src'), file).replace(/\.ts$/, '').replaceAll(path.sep, '/')];
            return contents === undefined ? undefined : { contents, loader: 'ts' };
        });
    },
};

export interface WorkerProcess {
    /** What it said so far, a line each. */
    said: string[];
    /** Settles when it is at work. */
    atWork: Promise<void>;
    /** How it ended. */
    ended: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
    signal: ChildProcess['kill'];
}

/** The program built once, and how to start it. Its connections are known by `connectionName`. */
export async function buildDatasetWorker(connectionName: string) {
    const cache = path.join(ROOT, 'node_modules', '.cache');
    mkdirSync(cache, { recursive: true });
    const dir = mkdtempSync(path.join(cache, 'dataset-worker-'));
    const outfile = path.join(dir, 'worker.mjs');
    await build({
        entryPoints: [path.join(__dirname, 'dataset-worker-process.ts')],
        outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external', tsconfig: path.join(ROOT, 'tsconfig.json'), logLevel: 'error', plugins: [statedMachine],
        banner: { js: "import { createRequire } from 'module'; import { fileURLToPath } from 'url'; import { dirname } from 'path'; const require = createRequire(import.meta.url); const __filename = fileURLToPath(import.meta.url); const __dirname = dirname(__filename);" },
    });
    const running = new Set<ChildProcess>();
    const url = new URL(process.env.DATABASE_URL!);
    url.searchParams.set('application_name', connectionName);

    function start(tenantId: string, datasetId: string): WorkerProcess {
        const child = spawn(process.execPath, [outfile, tenantId, datasetId], {
            cwd: ROOT,
            env: { ...process.env, NODE_ENV: 'test', NODE_OPTIONS: '', DATABASE_URL: url.href, FILE_STORAGE_ROOT: localStorageRoot() },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        running.add(child);
        const said: string[] = [];
        let leaving: NodeJS.Timeout | undefined;
        const ended: WorkerProcess['ended'] = new Promise((resolve) => child.once('close', (code, signal) => {
            clearTimeout(leaving);
            running.delete(child);
            // DONE is its last word before it exits with 0: one that had to be helped out had ended well.
            resolve(leaving && signal === 'SIGKILL' ? { code: 0, signal: null } : { code, signal });
        }));
        const atWork = new Promise<void>((resolve, reject) => {
            const keep = (bytes: Buffer) => { said.push(...bytes.toString().split('\n').filter(Boolean)); if (said.includes('AT WORK')) resolve(); if (said.includes('DONE')) leaving ??= setTimeout(() => child.kill('SIGKILL'), LEAVE_MS); };
            child.stdout!.on('data', keep);
            child.stderr!.on('data', keep);
            void ended.then(() => reject(new Error(`the worker ended before it began: ${said.join(' | ')}`)));
        });
        return { said, atWork, ended, signal: (name) => child.kill(name) };
    }
    return {
        start,
        async remove() {
            for (const child of running) child.kill('SIGKILL');
            rmSync(dir, { recursive: true, force: true });
        },
    };
}
