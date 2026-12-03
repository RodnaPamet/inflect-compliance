/**
 * Start docling-serve on a runner EXACTLY as production defines it.
 *
 *   npx tsx scripts/parse-fidelity/service.ts start --name docling --publish 127.0.0.1:5001:5001
 *   npx tsx scripts/parse-fidelity/service.ts start --name docling-offline --offline
 *
 * The definition is read from `deploy/docker-compose.prod.yml`'s `docling`
 * service (document parsing Phase 1.3), not restated here: the image digest,
 * the command, the read-only root, the tmpfs mounts, the dropped capabilities, the memory
 * and CPU limits and the environment. So what the Parse fidelity workflow
 * measures, and what its holds-nothing step (ragflow.md 1.6) proves, is the
 * container production runs, and an edit to the Compose service changes the
 * next run with it.
 *
 * Two things differ, and only these. The network: production's `parser`
 * network is internal and shared with the worker; here the service either
 * publishes one port on the runner's loopback (so the app's own seam can dial
 * it) or runs with NO network at all (`--offline`, which proves it needs none:
 * the internal network has no route out). And interpolation: the one
 * `${DOC_PARSER_API_KEY:-}` resolves to empty, because the runner holds no key.
 *
 * `healthcheck` is printed by `health-cmd` so the workflow can run the same
 * command inside the container that Docker runs in production.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

import * as yaml from 'js-yaml';

const run = promisify(execFile);
const COMPOSE = resolve(__dirname, '../../deploy/docker-compose.prod.yml');

export type DoclingDefinition = {
    image: string;
    environment?: Record<string, string>;
    read_only?: boolean;
    tmpfs?: string[];
    cap_drop?: string[];
    security_opt?: string[];
    pids_limit?: number;
    mem_limit?: string;
    cpus?: number;
    healthcheck?: { test?: string[] };
    command?: string[];
};

export function doclingDefinition(composeText = readFileSync(COMPOSE, 'utf8')): DoclingDefinition {
    const doc = yaml.load(composeText) as { services: Record<string, DoclingDefinition> };
    const svc = doc.services.docling;
    if (!svc) throw new Error('deploy/docker-compose.prod.yml defines no docling service');
    return svc;
}

/**
 * An environment value with Compose's `${NAME:-default}` resolved to its
 * default. Any other interpolation is refused: the runner holds none of
 * production's values, and a guessed one would be a different container.
 */
export function resolveValue(value: string): string {
    return value.replace(/(?<!\$)\$\{([^}]*)\}/g, (whole, inner: string) => {
        const m = /^[A-Z0-9_]+:-(.*)$/.exec(inner);
        if (!m) throw new Error(`cannot resolve ${whole} on a runner`);
        return m[1];
    });
}

/** `docker run` arguments for the definition, before the image. */
export function dockerRunArgs(def: DoclingDefinition, opts: { name: string; publish?: string; offline?: boolean }): string[] {
    const args = ['run', '-d', '--name', opts.name];
    if (def.read_only) args.push('--read-only');
    for (const t of def.tmpfs ?? []) args.push('--tmpfs', t);
    for (const c of def.cap_drop ?? []) args.push('--cap-drop', c);
    for (const s of def.security_opt ?? []) args.push('--security-opt', s);
    if (def.pids_limit !== undefined) args.push('--pids-limit', String(def.pids_limit));
    if (def.mem_limit !== undefined) args.push('--memory', String(def.mem_limit));
    if (def.cpus !== undefined) args.push('--cpus', String(def.cpus));
    for (const [k, v] of Object.entries(def.environment ?? {})) args.push('-e', `${k}=${resolveValue(String(v))}`);
    if (opts.offline) args.push('--network', 'none');
    else if (opts.publish) args.push('-p', opts.publish);
    args.push(def.image);
    // Compose's `$$` is a literal `$` for the shell inside the container.
    for (const c of def.command ?? []) args.push(c.replace(/\$\$/g, '$'));
    return args;
}

/** The healthcheck's command, without Compose's `CMD` marker. */
export function healthCommand(def: DoclingDefinition): string[] {
    const test = def.healthcheck?.test ?? [];
    if (test[0] !== 'CMD' || test.length < 2) throw new Error('the docling healthcheck is not a CMD array');
    return test.slice(1);
}

function arg(name: string): string | undefined {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
    const def = doclingDefinition();
    const command = process.argv[2];
    if (command === 'start') {
        const name = arg('name');
        if (!name) throw new Error('--name is required');
        const offline = process.argv.includes('--offline');
        const publish = arg('publish');
        if (!offline && !publish) throw new Error('--publish <host:port:port> or --offline is required');
        await run('docker', dockerRunArgs(def, { name, publish, offline }));
        console.log(`started ${name} from deploy/docker-compose.prod.yml (${offline ? 'no network' : `published ${publish}`})`);
        return;
    }
    if (command === 'image') {
        console.log(def.image);
        return;
    }
    if (command === 'health-cmd') {
        console.log(JSON.stringify(healthCommand(def)));
        return;
    }
    throw new Error('usage: service.ts start|image|health-cmd …');
}

if (require.main === module) {
    main().catch((err: unknown) => {
        console.error(err instanceof Error ? err.message : err);
        process.exit(1);
    });
}
