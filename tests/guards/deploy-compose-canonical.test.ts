/**
 * Structural ratchet — the prod Compose file is a CANONICAL artefact, not a
 * copy of one.
 *
 * REGRESSION CLASS
 * ----------------
 * `deploy/docker-compose.prod.yml` is the source of truth for the production
 * VM's stack structure, pushed by `deploy/apply.sh` and diffed by
 * `deploy/check-drift.sh` (#2849). Before that contract the host file was
 * hand-edited and the repo file was hand-edited independently; they diverged
 * by ~148 lines, and the repo copy — the one a person reaches for during an
 * incident — was the one that had never run.
 *
 * Three properties made the repo copy un-runnable, and each is a regression
 * a well-meaning diff can reintroduce:
 *
 *   1. A credential pasted in as a LITERAL. The live file carried inlined
 *      secrets where this one interpolates; "just make the deploy go" is how
 *      that happens, and this repo is public.
 *   2. A bind mount that production needs going missing. `prisma.config.ts`
 *      was mounted live and absent here for four months.
 *   3. A service that cannot start being left in the file. `pipelock`
 *      bind-mounts a signing key that does not exist on the VM — and Docker
 *      answers a missing bind-mount source by creating an empty DIRECTORY,
 *      so nothing fails until `up`. It now lives in an opt-in overlay.
 *
 * WHY THESE ASSERTIONS AVOID `toMatch`/`toContain` ON A WHOLE-FILE READ
 * --------------------------------------------------------------------
 * Both assertion-reach ratchets (#2246) run over this file. A needle matched
 * against an entire compose file is exactly the ambiguous shape Class D
 * counts, and `DRIFT_ALLOWANCE` is 0 in both — so every assertion below
 * extracts the construct it is about first and asserts on a value, never on
 * the file's text.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

import { repoRelativeFiles } from '../helpers/repo-files';
import { EMBED_CANDIDATES, RERANK_CANDIDATES } from '../../scripts/retriever-benchmark/candidates';
import { MAX_EMBED_BATCH, MAX_RERANK_PASSAGES } from '@/lib/ai/embeddings/types';
import { KNOWLEDGE_RERANK_POOL } from '@/app-layer/services/knowledge-search-revision';
import { DOCLING_DOCUMENT_TIMEOUT_S, DOCLING_REQUEST_TIMEOUT_MS } from '@/lib/ai/parsing/docling-provider';
import { SHUTDOWN_AUDIT_FLUSH_MS, SHUTDOWN_COLLAB_STORE_MS, SHUTDOWN_OTEL_MS } from '@/lib/observability/shutdown-budget';

const REPO_ROOT = path.resolve(__dirname, '../..');

const CANONICAL = 'deploy/docker-compose.prod.yml';
const OVERLAY = 'deploy/docker-compose.pipelock.yml';

const read = (rel: string): string =>
    fs.readFileSync(path.join(REPO_ROOT, rel), 'utf-8');

/** Lines with their leading `#` comments stripped — comments are prose here. */
const codeLines = (src: string): string[] =>
    src.split('\n').filter((l) => !/^\s*#/.test(l));

/** Top-level service names: the two-space-indented keys under `services:`. */
function serviceNames(src: string): string[] {
    const lines = src.split('\n');
    const start = lines.findIndex((l) => /^services:\s*$/.test(l));
    if (start === -1) return [];
    const names: string[] = [];
    for (let i = start + 1; i < lines.length; i++) {
        if (/^\S/.test(lines[i])) break; // next top-level key (`volumes:`)
        const m = /^ {2}([a-z0-9_-]+):\s*$/.exec(lines[i]);
        if (m) names.push(m[1]);
    }
    return names;
}

/** One service block: its `  <name>:` line up to the next sibling/top key. */
function serviceBlock(src: string, service: string): string[] {
    const lines = src.split('\n');
    const start = lines.findIndex((l) =>
        new RegExp(`^ {2}${service}:\\s*$`).test(l),
    );
    if (start === -1) return [];
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
        if (/^ {2}\S/.test(lines[i]) || /^\S/.test(lines[i])) {
            end = i;
            break;
        }
    }
    return lines.slice(start, end);
}

/** The `volumes:` list entries of a service block, as raw strings. */
function volumesOf(block: string[]): string[] {
    const start = block.findIndex((l) => /^ {4}volumes:\s*$/.test(l));
    if (start === -1) return [];
    const out: string[] = [];
    for (let i = start + 1; i < block.length; i++) {
        if (/^ {4}\S/.test(block[i])) break;
        const m = /^\s*-\s+(\S+)\s*$/.exec(block[i]);
        if (m) out.push(m[1]);
    }
    return out;
}

/**
 * Every credential this file carries, and how it is expressed.
 *
 * The check is the INVERSE of a denylist: rather than trying to recognise
 * what a secret looks like, it finds every place the three known credential
 * names are USED and asserts each one is a `${...}` reference. A pasted
 * literal at any of those sites fails, whatever the literal looks like.
 */
const CREDENTIAL_NAMES = [
    'POSTGRES_PASSWORD',
    'REDIS_PASSWORD',
    'DATA_ENCRYPTION_KEY',
] as const;

/** Non-comment lines that use a credential name, excluding pure references. */
function credentialUseLines(src: string, name: string): string[] {
    return codeLines(src).filter((l) => l.includes(name));
}

describe('deploy/docker-compose.prod.yml — no credential is a literal', () => {
    it.each(CREDENTIAL_NAMES)(
        '%s is only ever used as a ${…} interpolation',
        (name) => {
            const uses = credentialUseLines(read(CANONICAL), name);
            // A positive control on the detector itself: if a rename made
            // this name unfindable the loop below would pass vacuously.
            expect(uses.length).toBeGreaterThan(0);
            const literalUses = uses.filter((l) => !l.includes('${'));
            expect(literalUses).toEqual([]);
        },
    );

    it('every credential carries a :? fail-fast guard', () => {
        // Comments are masked at the READ SEAM (#2246). The compose file's
        // own header explains the mechanism using a literal `${VAR:?message}`
        // example, and scanning the raw text picked it up as a guarded
        // variable named VAR — a comment satisfying an assertion that is
        // meant to be about the configuration.
        const src = codeLines(read(CANONICAL)).join('\n');
        // The set of names guarded with `:?`, derived from the file. An
        // unguarded credential is one `docker compose up` away from starting
        // a container with an empty password instead of refusing.
        const guarded = new Set(
            Array.from(src.matchAll(/\$\{([A-Z_]+):\?/g), (m) => m[1]),
        );
        expect([...guarded].sort()).toEqual([...CREDENTIAL_NAMES].sort());
    });
});

describe('deploy/docker-compose.prod.yml — redis credential handling', () => {
    /**
     * These two assert the CALL SITES rather than the variable name, and
     * that distinction was measured: replacing
     * `--requirepass "${REDIS_PASSWORD:?…}"` with a literal reddened only
     * ONE of the tests above, because a scan keyed on the name cannot see a
     * secret that removed the name. The `:?` set check caught it; the
     * "only used as an interpolation" check passed vacuously on the one
     * remaining mention. A guard needs an axis that survives the rename.
     */
    const redisCommand = (): string =>
        codeLines(read(CANONICAL)).find((l) => l.includes('redis-server')) ?? '';

    it('--requirepass takes an interpolation, never a literal', () => {
        const cmd = redisCommand();
        expect(cmd).not.toBe('');
        const arg = /--requirepass\s+("?)(.*?)\1(?:\s|$)/.exec(cmd)?.[2] ?? '';
        expect(arg.startsWith('${')).toBe(true);
    });

    it('the healthcheck does not put the credential on the command line', () => {
        // The live host file ran `redis-cli --no-auth-warning -a <secret>
        // ping`, which puts the password in `docker inspect` output — the
        // place it is most likely to be pasted into a ticket. The repo form
        // uses REDISCLI_AUTH in the environment instead, which redis-cli
        // reads on its own.
        const block = serviceBlock(read(CANONICAL), 'redis');
        const test = block.filter((l) => l.includes('redis-cli'));
        expect(test.length).toBeGreaterThan(0);
        expect(test.filter((l) => /[-]a\b|--pass/.test(l))).toEqual([]);
    });
});

describe('deploy/docker-compose.prod.yml — the deployable set is complete', () => {
    const PRISMA_MOUNT = './prisma.config.ts:/app/prisma.config.ts:ro';

    it.each(['app', 'worker'])(
        '%s mounts prisma.config.ts (Prisma 7 resolves its config at runtime)',
        (service) => {
            const block = serviceBlock(read(CANONICAL), service);
            expect(block.length).toBeGreaterThan(0);
            expect(volumesOf(block)).toContain(PRISMA_MOUNT);
        },
    );

    it('the file the compose mounts exists in the repo at the path it names', () => {
        // apply.sh pushes prisma.config.ts to /opt/inflect/ so the mount
        // resolves. A mount naming a file the repo does not have would push
        // nothing and Docker would silently mount an empty directory.
        expect(fs.existsSync(path.join(REPO_ROOT, 'prisma.config.ts'))).toBe(true);
        expect(fs.existsSync(path.join(REPO_ROOT, 'deploy/init-roles.sh'))).toBe(true);
    });
});

describe('deploy compose — pipelock stays in the opt-in overlay', () => {
    it('the canonical file defines exactly the eleven services production runs', () => {
        // An EXACT list rather than a superset check, which is why adding a
        // service has to come through here: the regression this guard exists for
        // is a service that cannot start being left in the file, and `pipelock`
        // proved Docker answers a missing bind-mount by creating an empty
        // directory, so nothing fails until `up`. A new entry therefore gets
        // read by somebody.
        //
        // `laya` was added 2026-10-11 (step 6d) and REMOVED 2026-10-14, which is
        // the same scrutiny working in the other direction. It held 1.9 GiB of
        // RAM and ~5% of two vCPUs continuously while serving nothing —
        // `LegacyMatchVerdict` was 0 rows in production for its entire life,
        // because no evaluation record was ever committed and the adjudication
        // gate refuses `NO_EVALUATION`. Its Dockerfile and build workflow were
        // deleted the same day, and the root and staging stacks dropped the
        // service in #4178, so restoring it is a rebuild, not just an entry here.
        //
        // NOTE FOR WHOEVER RESTORES IT: the 6.68 GB pull is why it was named
        // here in the first place, and that cost returns with it.
        //
        // `tei-embed` was added 2026-11-15 (Retriever Phase 1.1): the
        // embedding seam's backend, held by its own block below. It left the
        // file again in #5687 until its patched image had a digest (D-L4-11),
        // and returned pinned to that digest (Retriever 1.1b).
        //
        // `tei-rerank` was added by Retriever 2.4 (owner, 2026-12-11): the
        // rerank seam's backend, on tei-embed's image and digest, held by its
        // own block below.
        //
        // `docling` was added by document parsing Phase 1.3: the parser seam's
        // backend, a NIGHTLY batch under the `parser` profile, which a plain
        // `up -d` never starts. Held by its own block below.
        //
        // `a2a-grpc` was added by #6124 (owner decision 2026-12-06: its own
        // container): the A2A gRPC binding's listener, the app image with its
        // ENTRYPOINT overridden, reached only through Caddy's h2c route.
        //
        // `collab` was added by Islestone module A25: the PM module's
        // collaboration server, the app image with its ENTRYPOINT overridden,
        // reached only through Caddy's `/collab` WebSocket route. Held by its
        // own block below.
        expect(serviceNames(read(CANONICAL)).sort()).toEqual([
            'a2a-grpc',
            'app',
            'caddy',
            'clamav',
            'collab',
            'docling',
            'pgbouncer',
            'postgres',
            'redis',
            'tei-embed',
            'tei-rerank',
            'watchtower',
            'worker',
        ]);
    });

    it('the overlay defines pipelock and nothing else', () => {
        expect(serviceNames(read(OVERLAY))).toEqual(['pipelock']);
    });

    it('the signing-key bind mount lives only in the overlay', () => {
        // It is the precondition the VM does not satisfy, and a missing
        // bind-mount source becomes an empty DIRECTORY rather than an error,
        // so its presence in the canonical file is un-runnable-by-default.
        const inOverlay = volumesOf(serviceBlock(read(OVERLAY), 'pipelock'));
        expect(inOverlay.some((v) => v.startsWith('./pipelock-signing.key'))).toBe(true);
        const canonicalVolumes = serviceNames(read(CANONICAL)).flatMap((s) =>
            volumesOf(serviceBlock(read(CANONICAL), s)),
        );
        expect(
            canonicalVolumes.filter((v) => v.includes('pipelock')),
        ).toEqual([]);
    });
});

/**
 * The pipelock overlay reads its own environment file (#5308, owner decision
 * 2026-11-14). It loaded `./.env.prod`, and `env_file:` hands the container
 * every variable in the file: DATA_ENCRYPTION_KEY, the master key over every
 * tenant's DEK, in a third-party image's environment. Nothing fails at `up`
 * when that comes back, so it is held here, on the PARSED service.
 */
describe('deploy compose — the pipelock overlay never receives the master key', () => {
    type Service = { env_file?: unknown; environment?: unknown; volumes?: unknown };
    const pipelock = (): Service =>
        (yaml.load(read(OVERLAY)) as { services: Record<string, Service> }).services.pipelock;

    /** The master-key variables, from the env schema itself, not a literal list. */
    const masterKeyVars = (): string[] => [
        ...new Set(
            Array.from(read('src/env.ts').matchAll(/^\s+(DATA_ENCRYPTION_KEY[A-Z_]*):/gm), (m) => m[1]),
        ),
    ];

    it('the schema read finds both master-key variables (the scan is not vacuous)', () => {
        expect(masterKeyVars().sort()).toEqual(['DATA_ENCRYPTION_KEY', 'DATA_ENCRYPTION_KEY_PREVIOUS']);
    });

    it('loads ./.env.pipelock and no other env file', () => {
        expect(pipelock().env_file).toEqual(['./.env.pipelock']);
    });

    it('names .env.prod nowhere in the service', () => {
        // Every value the service has: env_file, environment, volumes, the lot.
        expect(JSON.stringify(pipelock())).not.toContain('.env.prod');
    });

    it('names no master-key variable, as a key or inside a value', () => {
        const svc = JSON.stringify(pipelock());
        expect(masterKeyVars().filter((v) => svc.includes(v))).toEqual([]);
    });

    it('interpolates nothing, so the base file\'s --env-file scope cannot reach it', () => {
        // The usage line passes `--env-file .env.prod` for the BASE file; a
        // `${DATA_ENCRYPTION_KEY}` here would resolve from it. Comment lines are
        // prose and are dropped first.
        expect(codeLines(read(OVERLAY)).filter((l) => l.includes('${'))).toEqual([]);
    });

    it('its template sets no master-key variable and no line of .env.prod', () => {
        const assigned = codeLines(read('deploy/.env.pipelock.example'))
            .map((l) => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/.exec(l)?.[1])
            .filter((k): k is string => k !== undefined);
        expect(assigned.filter((k) => masterKeyVars().includes(k))).toEqual([]);
        const prodKeys = new Set(
            codeLines(read('deploy/.env.prod.example'))
                .map((l) => /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(l)?.[1])
                .filter((k): k is string => k !== undefined),
        );
        expect(prodKeys.size).toBeGreaterThan(0);
        expect(assigned.filter((k) => prodKeys.has(k))).toEqual([]);
    });
});

/**
 * The harness scanner's overlay (#3665): Inflect's own estate scanned from the
 * production VM. Parsed as YAML, so each assertion is on a value the service
 * actually has rather than on the file's text.
 *
 * Each property here is one a "make it start" edit would plausibly undo, and
 * none of them fails at `up`: an `env_file` of `.env.prod` hands the scanner the
 * master encryption key; a tag instead of a digest, or a Watchtower label, lets
 * the image change underneath the pin; a dropped hardening line goes unnoticed
 * because the scanner runs the same either way.
 *
 * Since scanent #26 the image is scanent's (`ghcr.io/rodnapamet/scanent`), and
 * the paths below are its image's: the CLI's default command, the proxy at
 * `/app/packages/scanner/dist/egress-proxy.js`, the configuration at
 * `/etc/scanent`.
 */
describe('deploy compose — the harness scanner stays in its own overlay, pinned and narrowed', () => {
    const SCANNER_OVERLAY = 'deploy/docker-compose.harness-scanner.yml';
    type Service = {
        image?: string;
        user?: string;
        read_only?: boolean;
        cap_drop?: string[];
        security_opt?: string[];
        env_file?: string[];
        environment?: unknown;
        volumes?: string[];
        ports?: unknown;
        expose?: unknown;
        labels?: unknown;
        command?: string[];
        entrypoint?: string[];
        networks?: string[];
        pids_limit?: number;
    };
    const doc = yaml.load(read(SCANNER_OVERLAY)) as { services: Record<string, Service>; networks?: Record<string, unknown> };
    const svc = doc.services['harness-scanner'];
    const proxy = doc.services['harness-egress'];

    it('defines the scanner and its egress proxy, and nothing else', () => {
        // The proxy is #5004 part C: the scanner's one way out.
        expect(Object.keys(doc.services).sort()).toEqual(['harness-egress', 'harness-scanner']);
    });

    it('pins scanent\'s published image by digest', () => {
        expect(svc.image).toMatch(/^ghcr\.io\/rodnapamet\/scanent@sha256:[0-9a-f]{64}$/);
    });

    it('no longer runs the in-repo scanner\'s image', () => {
        // The previous digest is kept in a comment for the rollback; no service
        // names it.
        for (const s of Object.values(doc.services)) expect(s.image).not.toContain('agent-harness-scanner');
    });

    it('reads its own environment file, never .env.prod, and interpolates nothing', () => {
        expect(svc.env_file).toEqual(['./.env.scanner']);
        // The only literals it sets are the ones that point it at its proxy,
        // and the statement that the proxy is scanent's own, which checks the
        // address it dials: no secret, and nothing interpolated from the
        // host's env files.
        expect(svc.environment).toEqual({
            HTTPS_PROXY: 'http://harness-egress:3128',
            HTTP_PROXY: 'http://harness-egress:3128',
            NO_PROXY: '',
            NODE_USE_ENV_PROXY: '1',
            EGRESS_PROXY_CHECKS_ADDRESSES: '1',
        });
        expect(read(SCANNER_OVERLAY)).not.toContain('${');
    });

    it('sits on an internal network only; the proxy is its one neighbour with a way out', () => {
        expect(svc.networks).toEqual(['harness-scanner-internal']);
        expect(doc.networks?.['harness-scanner-internal']).toEqual({ internal: true });
        expect([...(proxy.networks ?? [])].sort()).toEqual(['harness-scanner-egress', 'harness-scanner-internal']);
    });

    it('runs the proxy from the same pinned image, as narrowly as the scanner, holding no credential', () => {
        expect(proxy.image).toBe(svc.image);
        expect(proxy.entrypoint).toEqual(['node', '/app/packages/scanner/dist/egress-proxy.js']);
        expect(proxy.command).toEqual([]);
        expect(proxy.read_only).toBe(true);
        expect(proxy.user).toBe(svc.user);
        expect(proxy.cap_drop).toEqual(['ALL']);
        expect(proxy.security_opt).toEqual(['no-new-privileges:true']);
        expect(proxy.env_file).toBeUndefined();
        expect(proxy.volumes).toBeUndefined();
        expect(proxy.ports).toBeUndefined();
        expect(proxy.expose).toBeUndefined();
        expect(proxy.labels).toBeUndefined();
        expect(Object.keys(proxy.environment as Record<string, string>)).toEqual(['EGRESS_ALLOW', 'EGRESS_PRIVATE_CIDR_ALLOWLIST']);
    });

    it('lets the proxy dial one private address, the OpenShell gateway\'s, and no range', () => {
        // Owner decision 2026-12-18. Every other private address stays refused.
        expect((proxy.environment as Record<string, string>).EGRESS_PRIVATE_CIDR_ALLOWLIST).toBe('10.132.0.28/32');
    });

    it('runs read-only, unprivileged, as uid 65532, with every capability dropped', () => {
        // Not the image's 1000 (owner decision 2026-12-18): the OpenShell key
        // belongs to the scanner's uid, and on the VM 1000 is a login account's
        // kind of number. remote.sh refuses to configure when the VM holds it.
        expect(svc.read_only).toBe(true);
        expect(svc.user).toBe('65532:65532');
        expect(read('deploy/harness-scanner/remote.sh')).toMatch(/^SCANNER_UID=65532$/m);
        expect(svc.cap_drop).toEqual(['ALL']);
        expect(svc.security_opt).toEqual(['no-new-privileges:true']);
    });

    it('bounds the process count of both, as scanent\'s own template does', () => {
        expect(svc.pids_limit).toBe(256);
        expect(proxy.pids_limit).toBe(256);
    });

    it('mounts only its configuration directory and its OpenShell identity, read-only', () => {
        // No writable mount: with the `inflect` output alone the scanner writes nothing.
        // The identity is its own directory, never the worker's
        // /etc/inflect/openshell, at the same path inside as outside.
        expect(svc.volumes).toEqual([
            './harness-scanner:/etc/scanent:ro',
            '/etc/inflect/harness-scanner/openshell:/etc/inflect/harness-scanner/openshell:ro',
        ]);
    });

    it('serves nothing and is never auto-updated', () => {
        expect(svc.ports).toBeUndefined();
        expect(svc.expose).toBeUndefined();
        expect(svc.labels).toBeUndefined();
    });

    it('runs the schedule against the mounted configuration', () => {
        expect(svc.command).toEqual(['schedule', '--config', '/etc/scanent/config.json']);
    });
});

/**
 * The capacity budget (C1, 2026-11-12): every container on the production VM
 * has a memory limit and a CPU cap, and the memory limits together leave the
 * host 1.5 GB of its own.
 *
 * Before C1 no service declared either, so one container could take the whole
 * VM and the kernel chose what to kill when memory ran out. Each assertion is
 * one a "make it start" edit would plausibly undo — deleting a `mem_limit`
 * because a container was OOM-killed, or raising one past the budget — and
 * none of them fails at `up`. Parsed as YAML, so every assertion is on a value
 * the service has rather than on the file's text.
 *
 * The population is the canonical file plus each overlay that runs on the VM.
 * The pipelock overlay is not in it: it is not enabled, and its limits are owed
 * when it is. The OrangeHRM lab overlay was retired in the same change.
 */
describe('deploy compose — every container has a memory limit and a CPU cap, within the budget', () => {
    const BUDGETED_FILES = [
        CANONICAL,
        'deploy/docker-compose.harness-scanner.yml',
        'deploy/docker-compose.legacy-mcp-proving.yml',
    ] as const;

    /**
     * 32 GB host (`e2-highmem-4` since 2026-12-19, C2) minus 1.5 GB for the
     * kernel, Docker and the page cache. It was 14,848 on the 16 GB host.
     */
    const MEMORY_BUDGET_MIB = 31232;
    /** The VM's vCPU count: a cap above it is no cap at all. */
    const HOST_CPUS = 4;
    /**
     * Batch-shaped: capped at one core so the request path keeps the others.
     * The reranker is not one: a person waits for it, and its own cap is below.
     */
    const BATCH_SERVICES = ['clamav', 'worker', 'harness-scanner', 'tei-embed', 'docling'] as const;
    /**
     * The window rule (owner, 2026-11-13): a batch service that runs only
     * inside a scheduled window, started and stopped by a host timer, is not
     * counted against the standing line. Each is named here with its profile,
     * and the guard below holds that it carries that profile, so a service
     * cannot leave the standing sum by being listed: it must also be one a
     * plain `up -d` never starts.
     */
    const WINDOWED_SERVICES: Readonly<Record<string, string>> = { docling: 'parser' };

    type LimitedService = { mem_limit?: unknown; cpus?: unknown; profiles?: unknown };
    const servicesOf = (rel: string): Record<string, LimitedService> =>
        (yaml.load(read(rel)) as { services: Record<string, LimitedService> }).services;

    /**
     * A Compose byte value in MiB: a bare number of bytes, or a number with a
     * b/k/m/g suffix. Anything else is NaN, so an unparseable limit fails the
     * assertion that reads it rather than counting as zero against the budget.
     */
    function mib(value: unknown): number {
        if (typeof value === 'number') return value / (1024 * 1024);
        if (typeof value !== 'string') return NaN;
        const m = /^(\d+(?:\.\d+)?)\s*([bkmg])?b?$/i.exec(value.trim());
        if (!m) return NaN;
        const factor: Record<string, number> = { b: 1 / (1024 * 1024), k: 1 / 1024, m: 1, g: 1024 };
        return Number(m[1]) * factor[(m[2] ?? 'b').toLowerCase()];
    }

    const all = BUDGETED_FILES.flatMap((rel) =>
        Object.entries(servicesOf(rel)).map(([name, svc]) => ({ rel, name, svc })),
    );

    it('reads every budgeted file and finds its services (the scan is not vacuous)', () => {
        for (const rel of BUDGETED_FILES) {
            expect(Object.keys(servicesOf(rel)).length).toBeGreaterThan(0);
        }
        // Thirteen canonical services, the scanner and its proxy, the proving server.
        expect(all.length).toBe(16);
    });

    it('the byte parser reads the units Compose accepts', () => {
        expect(mib('1536m')).toBe(1536);
        expect(mib('2g')).toBe(2048);
        expect(mib('512M')).toBe(512);
        expect(mib(1073741824)).toBe(1024);
        expect(mib('lots')).toBeNaN();
        expect(mib(undefined)).toBeNaN();
    });

    it('every service declares a positive, parseable mem_limit', () => {
        const missing = all
            .filter(({ svc }) => !(mib(svc.mem_limit) > 0))
            .map(({ rel, name }) => `${rel}: ${name}`);
        expect(missing).toEqual([]);
    });

    it('every service declares a CPU cap above zero and no larger than the host', () => {
        const bad = all
            .filter(({ svc }) => {
                const cpus = Number(svc.cpus);
                return svc.cpus === undefined || !(cpus > 0 && cpus <= HOST_CPUS);
            })
            .map(({ rel, name }) => `${rel}: ${name}`);
        expect(bad).toEqual([]);
    });

    const windowed = (name: string) => Object.prototype.hasOwnProperty.call(WINDOWED_SERVICES, name);

    it('every windowed service carries its profile, and only windowed services carry one', () => {
        const profiled = all.filter(({ svc }) => svc.profiles !== undefined).map(({ name }) => name).sort();
        expect(profiled).toEqual(Object.keys(WINDOWED_SERVICES).sort());
        for (const [name, profile] of Object.entries(WINDOWED_SERVICES)) {
            const found = all.filter((s) => s.name === name);
            expect(found).toHaveLength(1);
            expect(found[0].svc.profiles).toEqual([profile]);
        }
    });

    it(`the STANDING memory limits together stay within ${MEMORY_BUDGET_MIB} MiB`, () => {
        const total = all.filter(({ name }) => !windowed(name)).reduce((sum, { svc }) => sum + mib(svc.mem_limit), 0);
        expect(total).toBeLessThanOrEqual(MEMORY_BUDGET_MIB);
    });

    /**
     * The window rule's own check, as the capacity budget's "window rule,
     * checked" paragraph makes it (docs/ai-architecture-roadmap.md): each
     * always-on service counts at its MEASURED highest `memory.peak` over the
     * parser window where one has been read, and at its LIMIT where none has,
     * plus the window's own service at its limit.
     *
     * It added every standing LIMIT until #6124. That stricter sum passed while
     * it could, and the `a2a-grpc` listener's 384 MiB put it 128 MiB over; this
     * comment said to replace it with the measured peaks rather than shrink a
     * limit to pass, which is what this is. A service measured since replaces
     * its limit here only with a figure read from the capacity recorder over
     * the window, and the figure's source is named beside it. Windows never
     * overlap, so one windowed service is counted at a time.
     */
    const MEASURED_WINDOW_PEAK_MIB: Readonly<Record<string, number>> = {
        // 2026-12-27, not the recorder: resident memory of the production build
        // of 3.639.0 after opening every page three times, higher than C1b's 593
        // and than anything the parser window does to it
        // (docs/implementation-notes/2026-12-27-prisma-memory.md).
        app: 1340,
        // C1b, 2026-11-14: 9 of 9 recorder passes over 00:15-01:45 UTC.
        clamav: 2099,
        postgres: 343,
        'harness-scanner': 134,
        'harness-egress': 85,
        'legacy-mcp-proving': 108,
        caddy: 51,
        redis: 30,
        watchtower: 39,
        pgbouncer: 14,
        // `VM capacity` history run 47096312981 (2026-12-03, 192 h): 452 MiB,
        // set inside the 2026-12-01 00:15-01:45 window. Higher than C1b's 385.
        worker: 452,
    };

    it('every measured window peak names a standing service, below its limit', () => {
        for (const [name, peak] of Object.entries(MEASURED_WINDOW_PEAK_MIB)) {
            const found = all.filter((s) => s.name === name);
            expect(found).toHaveLength(1);
            expect(windowed(name)).toBe(false);
            expect(peak).toBeGreaterThan(0);
            expect(peak).toBeLessThan(mib(found[0].svc.mem_limit));
        }
    });

    it(`inside each window, the standing services (measured, else limit) plus that window's service stay within ${MEMORY_BUDGET_MIB} MiB`, () => {
        const standing = all
            .filter(({ name }) => !windowed(name))
            .reduce((sum, { name, svc }) => sum + (MEASURED_WINDOW_PEAK_MIB[name] ?? mib(svc.mem_limit)), 0);
        const windows = all.filter(({ name }) => windowed(name));
        expect(windows.length).toBeGreaterThan(0);
        for (const { svc } of windows) {
            expect(standing + mib(svc.mem_limit)).toBeLessThanOrEqual(MEMORY_BUDGET_MIB);
        }
    });

    it.each(BATCH_SERVICES)('%s is batch-shaped and capped at one core', (name) => {
        const found = all.filter((s) => s.name === name);
        expect(found).toHaveLength(1);
        expect(Number(found[0].svc.cpus)).toBeLessThanOrEqual(1);
    });

    it('tei-rerank leaves the request path half the host, and yields the rest when it is wanted', () => {
        const found = all.filter((s) => s.name === 'tei-rerank');
        expect(found).toHaveLength(1);
        const svc = found[0].svc as LimitedService & { cpu_shares?: unknown };
        expect(Number(svc.cpus)).toBeLessThanOrEqual(HOST_CPUS / 2);
        // Half of Compose's default weight of 1,024.
        expect(Number(svc.cpu_shares)).toBeGreaterThan(0);
        expect(Number(svc.cpu_shares)).toBeLessThanOrEqual(512);
    });

    /**
     * `mem_limit` moves Node's DEFAULT heap ceiling: with no flag, V8 sizes old
     * space from the cgroup limit (measured: 2096 MiB unlimited, 792 MiB under
     * 1536m). A heap overrun then aborts at about half the limit, exit 134,
     * and no OOM-kill counter sees it. So the app image's two services state
     * the ceiling, below the limit, leaving room for native memory.
     */
    it.each(['app', 'worker'])('%s states a V8 heap ceiling below its mem_limit', (name) => {
        const svc = servicesOf(CANONICAL)[name] as LimitedService & {
            environment?: Record<string, unknown>;
        };
        const nodeOptions = String(svc.environment?.NODE_OPTIONS ?? '');
        const m = /(?:^|\s)--max-old-space-size=(\d+)(?:\s|$)/.exec(nodeOptions);
        expect(m).not.toBeNull();
        const heapMib = Number(m![1]);
        const limitMib = mib(svc.mem_limit);
        // Above the default the cgroup would otherwise impose (about half the
        // limit), and at most three quarters of it: the rest is buffers, code
        // and native allocations, which the old-space flag does not bound.
        expect(heapMib).toBeGreaterThan(limitMib / 2);
        expect(heapMib).toBeLessThanOrEqual(limitMib * 0.75);
    });

    it('the OrangeHRM lab is retired: no overlay, and no service of it in any deploy compose file', () => {
        const composeFiles = repoRelativeFiles().filter((f) => /^deploy\/docker-compose.*\.ya?ml$/.test(f));
        expect(composeFiles).toContain(CANONICAL);
        expect(composeFiles).not.toContain('deploy/docker-compose.orangehrm-lab.yml');
        const labServices = composeFiles.flatMap((f) =>
            Object.keys(servicesOf(f)).filter((n) => n.startsWith('orangehrm')),
        );
        expect(labServices).toEqual([]);
    });
});

/**
 * `tei-embed` (Retriever Phase 1.1, 2026-11-15): the embedding seam's backend.
 *
 * Each assertion is one a "make it start" edit would plausibly undo and none
 * fails at `up`: dropping the revision because a Hub fetch failed (the model's
 * `main` then decides what answers), handing it `.env.prod` like its
 * neighbours (every secret of the stack in a third party's process), publishing
 * a port to debug it, or making `app` wait for it (an embedder outage would
 * then hold the request path). Parsed as YAML, so each is on a value.
 */
describe('deploy compose — tei-embed is pinned, private and holds nothing of ours', () => {
    type TeiService = {
        image?: string;
        command?: unknown;
        ports?: unknown;
        env_file?: unknown;
        environment?: unknown;
        labels?: unknown;
        volumes?: unknown;
        healthcheck?: { test?: unknown };
        depends_on?: unknown;
    };
    const doc = yaml.load(read(CANONICAL)) as {
        services: Record<string, TeiService>;
        volumes?: Record<string, unknown>;
    };
    const svc = doc.services['tei-embed'];
    const command = (svc?.command ?? []) as unknown[];
    const arg = (flag: string): string | undefined => {
        const i = command.indexOf(flag);
        return i === -1 ? undefined : String(command[i + 1]);
    };

    it('exists, with its command as a list (the scan is not vacuous)', () => {
        expect(svc).toBeDefined();
        expect(Array.isArray(svc.command)).toBe(true);
    });

    it('runs OUR patched image by digest, never the upstream TEI image (D-L4-11)', () => {
        // deploy/tei-embed/Dockerfile is the benchmark's upstream digest plus
        // `apt-get upgrade`; tests/guards/tei-embed-image.test.ts holds that
        // FROM to the benchmark's pin and refuses the upstream repository in
        // every deploy Compose file. Here: the repository is exactly ours,
        // with no tag beside the digest (a tag would read as the pin and move).
        const parts = String(svc.image).split('@');
        expect(parts).toHaveLength(2);
        expect(parts[0]).toBe('ghcr.io/rodnapamet/tei-embed');
        expect(parts[1]).toMatch(/^sha256:[0-9a-f]{64}$/);
    });

    it('serves D-L4-3\'s embedder at the commit the benchmark pins', () => {
        const chosen = EMBED_CANDIDATES.find((c) => c.id === 'multilingual-e5-small');
        expect(chosen?.revision).toMatch(/^[0-9a-f]{40}$/);
        expect(arg('--model-id')).toBe(chosen?.model);
        expect(arg('--revision')).toBe(chosen?.revision);
    });

    it('listens on 8080 and admits the seam\'s largest batch', () => {
        expect(arg('--port')).toBe('8080');
        expect(Number(arg('--max-client-batch-size'))).toBeGreaterThanOrEqual(MAX_EMBED_BATCH);
    });

    it('publishes no port, and no Caddy site names it', () => {
        expect(svc.ports).toBeUndefined();
        const caddyMentions = read('deploy/caddy/Caddyfile').split('tei-embed').length - 1;
        expect(caddyMentions).toBe(0);
    });

    it('receives no environment file, no environment and interpolates nothing', () => {
        expect(svc.env_file).toBeUndefined();
        expect(svc.environment).toBeUndefined();
        const block = serviceBlock(read(CANONICAL), 'tei-embed');
        expect(block.length).toBeGreaterThan(10);
        expect(codeLines(block.join('\n')).filter((l) => l.includes('${'))).toEqual([]);
    });

    it('is not auto-updated: Watchtower watches only app and worker', () => {
        expect(JSON.stringify(svc.labels ?? {})).not.toContain('watchtower');
    });

    it('keeps its weights in a named volume, so a recreate does not refetch them', () => {
        expect(svc.volumes).toEqual(['tei-embed-data:/data']);
        expect(Object.keys(doc.volumes ?? {})).toContain('tei-embed-data');
    });

    it('runs read-only, with every capability dropped and no privilege gain', () => {
        const hardened = svc as TeiService & {
            read_only?: unknown;
            cap_drop?: unknown;
            security_opt?: unknown;
            pids_limit?: unknown;
        };
        expect(hardened.read_only).toBe(true);
        expect(hardened.cap_drop).toEqual(['ALL']);
        expect(hardened.security_opt).toEqual(['no-new-privileges:true']);
        expect(Number(hardened.pids_limit)).toBeGreaterThan(0);
    });

    it('carries a healthcheck on its own /health', () => {
        expect(svc.healthcheck?.test).toEqual(
            expect.arrayContaining(['http://127.0.0.1:8080/health']),
        );
    });

    it('no service waits for it: an embedder outage never holds another container', () => {
        const waiting = Object.entries(doc.services)
            .filter(([, s]) => JSON.stringify(s.depends_on ?? {}).includes('tei-embed'))
            .map(([name]) => name);
        expect(waiting).toEqual([]);
    });
});

/**
 * `tei-rerank` (Retriever 2.4, owner 2026-12-11): the rerank seam's backend, a
 * sibling of tei-embed on the same image. The same edits a "make it start"
 * change would plausibly make are refused as for tei-embed, plus two of its
 * own: a revision or batch size that drifts from what search sends (a /rerank
 * over 32 texts is refused by TEI's default), and an image that leaves
 * tei-embed's digest (the two would then be patched on different weeks).
 */
describe('deploy compose — tei-rerank is pinned, private and holds nothing of ours', () => {
    type TeiService = {
        image?: string;
        command?: unknown;
        ports?: unknown;
        env_file?: unknown;
        environment?: unknown;
        labels?: unknown;
        volumes?: unknown;
        healthcheck?: { test?: unknown };
        depends_on?: unknown;
        read_only?: unknown;
        cap_drop?: unknown;
        security_opt?: unknown;
        pids_limit?: unknown;
        profiles?: unknown;
    };
    const doc = yaml.load(read(CANONICAL)) as {
        services: Record<string, TeiService>;
        volumes?: Record<string, unknown>;
    };
    const svc = doc.services['tei-rerank'];
    const command = (svc?.command ?? []) as unknown[];
    const arg = (flag: string): string | undefined => {
        const i = command.indexOf(flag);
        return i === -1 ? undefined : String(command[i + 1]);
    };

    it('exists, with its command as a list (the scan is not vacuous)', () => {
        expect(svc).toBeDefined();
        expect(Array.isArray(svc.command)).toBe(true);
    });

    it("runs tei-embed's patched image by the same digest", () => {
        const parts = String(svc.image).split('@');
        expect(parts).toHaveLength(2);
        expect(parts[0]).toBe('ghcr.io/rodnapamet/tei-embed');
        expect(parts[1]).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(svc.image).toBe(doc.services['tei-embed'].image);
    });

    it("serves D-L4-3's reranker, as amended, at the commit the benchmark pins", () => {
        const chosen = RERANK_CANDIDATES.find((c) => c.id === 'mmarco-minilm-l12');
        expect(chosen?.revision).toMatch(/^[0-9a-f]{40}$/);
        expect(arg('--model-id')).toBe(chosen?.model);
        expect(arg('--revision')).toBe(chosen?.revision);
    });

    it("listens on 8080 and admits search's whole pool in one /rerank", () => {
        expect(arg('--port')).toBe('8080');
        expect(KNOWLEDGE_RERANK_POOL).toBeLessThanOrEqual(MAX_RERANK_PASSAGES);
        expect(Number(arg('--max-client-batch-size'))).toBeGreaterThanOrEqual(MAX_RERANK_PASSAGES);
    });

    it('is always on (no profile): search calls it on the request path', () => {
        expect(svc.profiles).toBeUndefined();
    });

    it('publishes no port, and no Caddy site names it', () => {
        expect(svc.ports).toBeUndefined();
        expect(read('deploy/caddy/Caddyfile').split('tei-rerank').length - 1).toBe(0);
    });

    it('receives no environment file, no environment and interpolates nothing', () => {
        expect(svc.env_file).toBeUndefined();
        expect(svc.environment).toBeUndefined();
        const block = serviceBlock(read(CANONICAL), 'tei-rerank');
        expect(block.length).toBeGreaterThan(10);
        expect(codeLines(block.join('\n')).filter((l) => l.includes('${'))).toEqual([]);
    });

    it('is not auto-updated: Watchtower watches only app and worker', () => {
        expect(JSON.stringify(svc.labels ?? {})).not.toContain('watchtower');
    });

    it("keeps its weights in its OWN named volume, never tei-embed's", () => {
        expect(svc.volumes).toEqual(['tei-rerank-data:/data']);
        expect(Object.keys(doc.volumes ?? {})).toContain('tei-rerank-data');
    });

    it('runs read-only, with every capability dropped and no privilege gain', () => {
        expect(svc.read_only).toBe(true);
        expect(svc.cap_drop).toEqual(['ALL']);
        expect(svc.security_opt).toEqual(['no-new-privileges:true']);
        expect(Number(svc.pids_limit)).toBeGreaterThan(0);
    });

    it('carries a healthcheck on its own /health', () => {
        expect(svc.healthcheck?.test).toEqual(expect.arrayContaining(['http://127.0.0.1:8080/health']));
    });

    it('no service waits for it: a reranker outage keeps the dense order, never holds a container', () => {
        const waiting = Object.entries(doc.services)
            .filter(([, s]) => JSON.stringify(s.depends_on ?? {}).includes('tei-rerank'))
            .map(([name]) => name);
        expect(waiting).toEqual([]);
    });
});

/**
 * `docling` (document parsing Phase 1.3): the parser seam's backend, run as a
 * nightly batch (owner, 2026-11-13; the capacity budget's window rule).
 *
 * Each assertion is one a "make it start" or "make it reachable" edit would
 * plausibly undo, and none fails at `up`: dropping the profile (it would then
 * run all day, against the standing line), putting it on the default network
 * or publishing a port to debug it (every container, `app` included, could
 * reach it; the worker is its one caller, G8), handing it `.env.prod` (every
 * secret of the stack in a third party's process), a writable root or a volume
 * (a parse could leave a document behind: ragflow.md 1.6), or making another
 * service wait for it (outside its window it does not exist).
 */
describe('deploy compose — docling is a nightly, private parser that holds nothing', () => {
    type DoclingService = {
        image?: string;
        profiles?: unknown;
        ports?: unknown;
        expose?: unknown;
        env_file?: unknown;
        environment?: Record<string, unknown>;
        labels?: unknown;
        volumes?: unknown;
        networks?: unknown;
        read_only?: unknown;
        tmpfs?: unknown;
        cap_drop?: unknown;
        security_opt?: unknown;
        pids_limit?: unknown;
        restart?: unknown;
        healthcheck?: { test?: unknown };
        depends_on?: unknown;
    };
    const doc = yaml.load(read(CANONICAL)) as {
        services: Record<string, DoclingService>;
        networks?: Record<string, { internal?: boolean } | null>;
    };
    const svc = doc.services.docling;

    it('exists (the scan is not vacuous)', () => {
        expect(svc).toBeDefined();
    });

    it('runs docling-serve-cpu by digest, the image the Parse fidelity workflow measured', () => {
        const parts = String(svc.image).split('@');
        expect(parts).toHaveLength(2);
        expect(parts[0]).toMatch(/^ghcr\.io\/docling-project\/docling-serve-cpu:v[\d.]+$/);
        expect(parts[1]).toMatch(/^sha256:[0-9a-f]{64}$/);
        const wf = yaml.load(read('.github/workflows/parse-fidelity.yml')) as { env: Record<string, string> };
        expect(wf.env.DOCLING_IMAGE).toBe(svc.image);
    });

    it('sits under the parser profile, so a plain `up -d` never starts it', () => {
        expect(svc.profiles).toEqual(['parser']);
    });

    it('is on the internal `parser` network alone, which only the worker shares', () => {
        expect(svc.networks).toEqual(['parser']);
        expect(doc.networks?.parser).toEqual({ internal: true });
        const onParser = Object.entries(doc.services)
            .filter(([, s]) => JSON.stringify(s.networks ?? []).includes('"parser"'))
            .map(([name]) => name)
            .sort();
        expect(onParser).toEqual(['docling', 'worker']);
        expect(doc.services.worker.networks).toEqual(['default', 'parser']);
    });

    it('publishes no port, and no Caddy site names it', () => {
        expect(svc.ports).toBeUndefined();
        expect(svc.expose).toBeUndefined();
        expect(read('deploy/caddy/Caddyfile').split('docling').length - 1).toBe(0);
    });

    it('receives no environment file, and its one interpolation is the optional parser key', () => {
        expect(svc.env_file).toBeUndefined();
        const block = serviceBlock(read(CANONICAL), 'docling');
        expect(block.length).toBeGreaterThan(10);
        // `$$` is an escape for the container's shell, not an interpolation.
        const interpolated = codeLines(block.join('\n')).flatMap((l) => [...l.matchAll(/(?<!\$)\$\{([^}]*)\}/g)].map((m) => m[1]));
        expect(interpolated).toEqual(['DOC_PARSER_API_KEY:-']);
        expect(svc.environment?.DOC_PARSER_API_KEY).toBe('${DOC_PARSER_API_KEY:-}');
        // Never DOCLING_SERVE_API_KEY directly: docling-serve reads an empty
        // value as None and fails at import (Parse fidelity run 47098594687).
        expect(svc.environment?.DOCLING_SERVE_API_KEY).toBeUndefined();
    });

    it('hands the key over only when it is set, then runs the image\'s own command', () => {
        const cmd = (svc as DoclingService & { command?: string[] }).command ?? [];
        expect(cmd.slice(0, 2)).toEqual(['/bin/sh', '-c']);
        expect(cmd[2]).toBe(
            'if [ -n "$${DOC_PARSER_API_KEY}" ]; then export DOCLING_SERVE_API_KEY="$${DOC_PARSER_API_KEY}"; fi; unset DOC_PARSER_API_KEY; exec docling-serve run', // pragma: allowlist secret
        );
    });

    it('holds nothing: read-only root, tmpfs scratch, no volume, single-use results', () => {
        expect(svc.read_only).toBe(true);
        expect(svc.volumes).toBeUndefined();
        const tmpfs = (svc.tmpfs ?? []) as string[];
        expect(tmpfs.map((t) => t.split(':')[0]).sort()).toEqual(['/scratch', '/tmp']);
        expect(svc.environment?.DOCLING_SERVE_SCRATCH_PATH).toBe('/scratch');
        expect(svc.environment?.DOCLING_SERVE_SINGLE_USE_RESULTS).toBe('true');
        expect(Number(svc.environment?.DOCLING_SERVE_RESULT_REMOVAL_DELAY)).toBeLessThanOrEqual(60);
        expect(svc.environment?.DOCLING_SERVE_ENABLE_UI).toBe('false');
    });

    /*
     * 2026-12-18: the seam's one-at-a-time gate held, but docling-serve's local
     * engine runs TWO worker threads by default, each with its own models, and
     * a conversion whose caller gave up cannot be stopped: an abandoned parse
     * ran on beside its retry. One thread, and a per-document ceiling under
     * the seam's deadline, make the parser itself one-at-a-time.
     */
    it('converts one document at a time and stops a slow one before the client gives up', () => {
        const env = svc.environment ?? {};
        expect(env.DOCLING_SERVE_ENG_LOC_NUM_WORKERS).toBe('1');
        expect(Number(env.DOCLING_SERVE_MAX_DOCUMENT_TIMEOUT)).toBe(DOCLING_DOCUMENT_TIMEOUT_S);
        expect(Number(env.DOCLING_SERVE_MAX_DOCUMENT_TIMEOUT) * 1000).toBeLessThan(DOCLING_REQUEST_TIMEOUT_MS);
        // The synchronous endpoint must wait longer than the client does, or
        // the parser answers with an error while the client is still willing.
        expect(Number(env.DOCLING_SERVE_MAX_SYNC_WAIT) * 1000).toBeGreaterThan(DOCLING_REQUEST_TIMEOUT_MS);
    });

    it('runs with every capability dropped, no privilege gain and a bounded restart', () => {
        expect(svc.cap_drop).toEqual(['ALL']);
        expect(svc.security_opt).toEqual(['no-new-privileges:true']);
        expect(Number(svc.pids_limit)).toBeGreaterThan(0);
        expect(svc.restart).toBe('on-failure:3');
    });

    it('carries a healthcheck on its own /health, which the window script waits for', () => {
        expect(JSON.stringify(svc.healthcheck?.test)).toContain('http://127.0.0.1:5001/health');
    });

    it('is not auto-updated, and no service waits for it', () => {
        expect(JSON.stringify(svc.labels ?? {})).not.toContain('watchtower');
        const waiting = Object.entries(doc.services)
            .filter(([, s]) => JSON.stringify(s.depends_on ?? {}).includes('docling'))
            .map(([name]) => name);
        expect(waiting).toEqual([]);
    });
});

describe('deploy compose — PM_FILES=1 in the env file stops no process', () => {
    it('gives every service that reads `.env.prod` the same staging path', () => {
        // `src/env.ts` refuses PM_FILES=1 without a staging path in ANY process
        // that loads it, so one service left out would crash-loop on the day the
        // operator opens the switch.
        const services = (yaml.load(read(CANONICAL)) as { services: Record<string, { env_file?: unknown; environment?: Record<string, unknown> }> }).services;
        const paths = Object.entries(services)
            .filter(([, service]) => service.env_file !== undefined)
            .map(([name, service]) => [name, service.environment?.PM_FILE_UPLOAD_STAGING_PATH]);
        expect(Object.fromEntries(paths)).toEqual({
            app: '/data/uploads/pm-staging',
            worker: '/data/uploads/pm-staging',
            'a2a-grpc': '/data/uploads/pm-staging',
            collab: '/data/uploads/pm-staging',
        });
    });
});

describe('deploy compose — collab runs once, is reached through Caddy only, and stops in time to store', () => {
    type CollabService = {
        image?: string;
        entrypoint?: unknown;
        command?: unknown;
        ports?: unknown;
        expose?: unknown;
        deploy?: unknown;
        scale?: unknown;
        environment?: Record<string, unknown>;
        depends_on?: Record<string, unknown>;
        stop_grace_period?: unknown;
        healthcheck?: { test?: unknown };
    };
    const services = (yaml.load(read(CANONICAL)) as { services: Record<string, CollabService> }).services;
    const svc = services.collab!;
    const caddy = codeLines(read('deploy/caddy/Caddyfile')).join('\n');

    it('is the app image running its own bundle, with SIGTERM reaching Node', () => {
        expect(svc.image).toBe(services.app!.image);
        expect(svc.entrypoint).toEqual(['/bin/sh', '-c']);
        expect(svc.command).toEqual(['exec node dist/collab.mjs']);
    });

    it('is one instance: documents are held in memory, so a second would split their editors', () => {
        expect(svc.deploy).toBeUndefined();
        expect(svc.scale).toBeUndefined();
    });

    it('has the whole of its shutdown before Compose kills it', () => {
        const seconds = Number(/^(\d+)s$/.exec(String(svc.stop_grace_period))?.[1]);
        expect(seconds * 1000).toBeGreaterThanOrEqual(SHUTDOWN_COLLAB_STORE_MS + SHUTDOWN_AUDIT_FLUSH_MS + SHUTDOWN_OTEL_MS);
    });

    it('publishes no port; Caddy names the public one and never the private one', () => {
        expect(svc.ports).toBeUndefined();
        expect(caddy.match(/collab:\d+/g)).toEqual([`collab:${svc.environment!.COLLAB_PORT}`]);
        expect(caddy).not.toContain(String(svc.environment!.COLLAB_INTERNAL_PORT));
        // Only a WebSocket upgrade is proxied; the rest of the path is a 404, before the app's own route.
        const [upgrade, other, app] = ['handle @collabUpgrade {', 'handle @collabOther {', 'reverse_proxy app:3000 {'].map((l) => caddy.indexOf(l));
        expect(upgrade).toBeGreaterThan(0);
        expect(other).toBeGreaterThan(upgrade!);
        expect(app).toBeGreaterThan(other!);
        // The limit of upgrades per address reads this header: Caddy sets it from the connection, never passing on the client's.
        expect(caddy.slice(upgrade, other)).toContain('header_up X-Forwarded-For {remote_host}');
    });

    it('is checked, and called by the app and the worker, on its private port', () => {
        const at = String(svc.environment!.COLLAB_INTERNAL_PORT);
        expect(JSON.stringify(svc.healthcheck?.test)).toContain(`http://127.0.0.1:${at}/healthz`);
        for (const name of ['app', 'worker']) expect(services[name]!.environment!.COLLAB_INTERNAL_URL).toBe(`http://collab:${at}`);
    });

    it('nothing waits for it: without it the rest of the stack starts and serves', () => {
        const waiting = Object.keys(services).filter((name) => Object.hasOwn(services[name]!.depends_on ?? {}, 'collab'));
        expect(waiting).toEqual([]);
    });
});

describe('deploy scripts — the mechanism that keeps repo and VM in step', () => {
    it.each(['deploy/apply.sh', 'deploy/check-drift.sh'])(
        '%s exists and is executable',
        (rel) => {
            const abs = path.join(REPO_ROOT, rel);
            expect(fs.existsSync(abs)).toBe(true);
            expect(fs.statSync(abs).mode & 0o111).not.toBe(0);
        },
    );

    it('apply.sh passes BOTH host env files, so interpolation and env_file agree', () => {
        // `env_file:` is not interpolation scope. Dropping `.env.prod` from
        // the --env-file list makes DATA_ENCRYPTION_KEY unresolvable at
        // compose level AND lets the compose-level value diverge from the
        // one the container reads; dropping `.env` makes POSTGRES_PASSWORD
        // unresolvable. This asserts the ENV_FILES array itself, which is
        // the single place apply.sh spells them.
        const declaration = codeLines(read('deploy/apply.sh')).filter((l) =>
            l.startsWith('ENV_FILES='),
        );
        expect(declaration).toEqual(['ENV_FILES=(".env" ".env.prod")']);
    });

    it('both scripts refuse a non-canonical COMPOSE_BASENAME by default', () => {
        // Without this, `COMPOSE_BASENAME=docker-compose.pipelock.yml` is a
        // supported invocation of both — and drift would report green on a
        // file nobody deploys.
        //
        // Anchored at the line START: an unanchored `includes` also matched
        // the refusal message that NAMES the variable, so the assertion was
        // reading its own error text as a second assignment.
        for (const rel of ['deploy/apply.sh', 'deploy/check-drift.sh']) {
            const assignments = codeLines(read(rel)).filter((l) =>
                l.startsWith('CANONICAL_COMPOSE='),
            );
            expect(assignments).toEqual([
                'CANONICAL_COMPOSE="docker-compose.prod.yml"',
            ]);
        }
    });
});

/**
 * The `Scanner VM` workflow reaches the production VM as root, with every
 * credential the harness scanner holds (#3665). Each property below is one an
 * edit "to make it work" would plausibly undo, and none of them would fail a
 * run: the workflow simply becomes something nobody approved. Parsed as YAML,
 * so each assertion is on a value the workflow has, not on its text.
 */
type Step = { name?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string>; run?: string; if?: string };
const wf = yaml.load(read('.github/workflows/scanner-vm.yml')) as {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    jobs: Record<string, { environment?: string; steps: Step[] }>;
};
const job = wf.jobs['scanner-vm'];
const steps = job.steps;

describe('the Scanner VM workflow', () => {
    it('runs only when a person dispatches it', () => {
        expect(Object.keys(wf.on)).toEqual(['workflow_dispatch']);
    });

    it('runs in the production environment, whose reviewer approves each run', () => {
        expect(Object.keys(wf.jobs)).toEqual(['scanner-vm']);
        expect(job.environment).toBe('production');
    });

    it('holds an OIDC token and read access to the code, and nothing else', () => {
        expect(wf.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    });

    it('authenticates to GCP by Workload Identity Federation, never with a key', () => {
        const auth = steps.filter((s) => s.uses?.startsWith('google-github-actions/auth@'));
        expect(auth).toHaveLength(1);
        expect(Object.keys(auth[0].with ?? {}).sort()).toEqual(['service_account', 'workload_identity_provider']);
    });

    it('reads secrets in one step, which only writes the staged files', () => {
        const withSecrets = steps.filter((s) => JSON.stringify(s).includes('secrets.'));
        expect(withSecrets.map((s) => s.name)).toEqual(['Write the configuration and the credential lines']);
        expect(withSecrets[0].if).toBe("inputs.action == 'configure'");
        expect(withSecrets[0].run).toBe('deploy/harness-scanner/stage-config.sh "$RUNNER_TEMP/harness-scanner"');
    });

    it('always removes the staged credentials from the runner', () => {
        const last = steps[steps.length - 1];
        expect(last.if).toBe('always()');
        expect(last.run).toBe('rm -rf "$RUNNER_TEMP/harness-scanner"');
    });
});

describe('the scripts it runs print no credential', () => {
    const scripts = ['deploy/harness-scanner/remote.sh', 'deploy/harness-scanner/vm.sh', 'deploy/harness-scanner/stage-config.sh'];
    const code = (rel: string) =>
        read(rel)
            .split('\n')
            .filter((l) => !/^\s*#/.test(l));

    it.each(scripts)('%s never traces its commands', (rel) => {
        expect(code(rel).filter((l) => /set\s+-[a-z]*x|set\s+-o\s+xtrace/.test(l))).toEqual([]);
    });

    it.each(scripts)('%s never prints an environment file', (rel) => {
        expect(code(rel).filter((l) => /\b(cat|less|more|head|tail)\b[^|]*\.env(\.prod|\.scanner)?\b/.test(l))).toEqual([]);
    });

    it('configure has the pinned image read the staged configuration, and compares its hosts to EGRESS_ALLOW, before installing anything', () => {
        const lines = code('deploy/harness-scanner/remote.sh');
        const hosts = lines.findIndex((l) => l.includes('hosts --config /etc/scanent/config.json --format egress-allow'));
        const compare = lines.findIndex((l) => l.includes("sed -n 's/^ *EGRESS_ALLOW: *//p'"));
        const firstInstall = lines.findIndex((l) => l.includes('install -m 0644 -o root -g root'));
        expect(hosts).toBeGreaterThan(-1);
        expect(compare).toBeGreaterThan(hosts);
        expect(firstInstall).toBeGreaterThan(compare);
        // The configuration check runs with no network.
        expect(lines.slice(hosts - 2, hosts + 1).join('\n')).toContain('--network none');
        // And so does the OpenShell configuration's, before the same comparison.
        const openshell = lines.findIndex((l) => l.includes('hosts --config /etc/scanent/config.openshell.json --format egress-allow'));
        expect(openshell).toBeGreaterThan(-1);
        expect(compare).toBeGreaterThan(openshell);
        expect(lines.slice(openshell - 2, openshell + 1).join('\n')).toContain('--network none');
    });

    it('configure refuses a VM where an account or a group holds the scanner\'s uid, before installing anything', () => {
        const lines = code('deploy/harness-scanner/remote.sh');
        const configure = lines.findIndex((l) => l.trim() === 'configure)');
        const held = lines.findIndex((l, i) => i > configure && l.includes('if uid_held; then'));
        const firstInstall = lines.findIndex((l) => l.includes('install -m 0644 -o root -g root'));
        expect(configure).toBeGreaterThan(-1);
        expect(held).toBeGreaterThan(configure);
        expect(firstInstall).toBeGreaterThan(held);
        expect(lines[held + 2].trim()).toBe('exit 1');
    });

    it('the dry run sends the report to the summariser, never to the log', () => {
        const lines = code('deploy/harness-scanner/remote.sh');
        const scan = lines.findIndex((l) => l.includes('scan --dry-run'));
        expect(scan).toBeGreaterThan(-1);
        expect(lines[scan].trimEnd().endsWith('\\')).toBe(true);
        expect(lines[scan + 1].trim().startsWith('| docker run --rm -i --network none --entrypoint node')).toBe(true);
    });

    /**
     * The summariser itself, RUN over a fake dry-run output. Its log is
     * public, so it may print counts and states only: the H4/H5 lines count
     * registered agents, read a met verdict without evidence as not met, and
     * name no agent, register id or evidence pointer.
     */
    it('the dry run counts the H4/H5 verdicts of registered agents, and names none of them', () => {
        const all = read('deploy/harness-scanner/remote.sh').split('\n');
        const open = all.findIndex((l) => l.includes('--entrypoint node "$IMAGE" -e \''));
        expect(open).toBeGreaterThan(-1);
        const close = all.findIndex((l, i) => i > open && l === "});'");
        expect(close).toBeGreaterThan(open);
        const program = [...all.slice(open + 1, close), '});'].join('\n');
        const verdict = (criterion: string, met: boolean, evidence: string | null) => ({ criterion, met, evidence });
        const agentReport = {
            contract: 'inflect-agent-harness/5',
            population: { sources: [{ kind: 'inflect-register', status: 'COMPLETE', rows: 2 }] },
            agents: [
                {
                    discoveredId: 'secret-agent-one',
                    registeredAgentId: 'reg-secret-1',
                    verdicts: [
                        verdict('H3.egress_enforced', true, 'proxy-pointer'),
                        verdict('H4.receipts', true, 'receipt-pointer'),
                        verdict('H4.token_budget', true, null),
                        verdict('H5.sample_audit', true, 'sample-pointer'),
                        verdict('H5.sample_audit', false, 'sample-pointer-2'),
                    ],
                },
                { discoveredId: 'secret-agent-two', registeredAgentId: 'reg-secret-2', verdicts: [verdict('H4.receipts', false, null)] },
                { discoveredId: 'shadow-agent', registeredAgentId: null, verdicts: [verdict('H4.receipts', true, 'x')] },
            ],
        };
        const integrations = { contract: 'scanent-integrations/2', sources: [{ kind: 'github-integrations', status: 'COMPLETE', rows: 1 }], applications: [] };
        const run = spawnSync(process.execPath, ['-e', program], {
            input: `${JSON.stringify(agentReport)}\n${JSON.stringify(integrations)}\n`,
            encoding: 'utf8',
        });
        expect(run.status).toBe(0);
        const out = run.stdout;
        expect(out).toContain('registered agents: 2\n');
        expect(out).toContain('H4.receipts: met 1, not met 1, not reported 0\n');
        // Met without evidence is not met.
        expect(out).toContain('H4.token_budget: met 0, not met 1, not reported 1\n');
        // Reported twice: judged on the worse answer.
        expect(out).toContain('H5.sample_audit: met 0, not met 1, not reported 1\n');
        expect(out).toContain('H5.skills_evaluated: met 0, not met 0, not reported 2\n');
        expect(out).toContain('every source COMPLETE\n');
        for (const name of ['secret-agent', 'reg-secret', 'shadow-agent', 'receipt-pointer', 'sample-pointer']) {
            expect(out).not.toContain(name);
        }
        expect(out).toContain('dry run: 2 line(s); reports: inflect-agent-harness/5, scanent-integrations/2\n');
    });

    /**
     * A line that is not a report is described by its SHAPE, never its text:
     * a report cut short on its way out of the container reads as
     * "truncated", and nothing it carried reaches the public log.
     */
    it('the dry run describes a line that is not a report by its shape only', () => {
        const all = read('deploy/harness-scanner/remote.sh').split('\n');
        const open = all.findIndex((l) => l.includes('--entrypoint node "$IMAGE" -e \''));
        const close = all.findIndex((l, i) => i > open && l === "});'");
        const program = [...all.slice(open + 1, close), '});'].join('\n');
        const agentReport = JSON.stringify({ contract: 'inflect-agent-harness/5', population: { sources: [] }, agents: [] });
        const cut = JSON.stringify({ contract: 'scanent-integrations/2', secretName: 'leaked-app-name' }).slice(0, 50);
        const run = spawnSync(process.execPath, ['-e', program], {
            input: `${agentReport}\n${cut}\nWARN stray-word\n`,
            encoding: 'utf8',
        });
        expect(run.status).toBe(1);
        const out = run.stdout;
        expect(out).toContain('dry run: 3 line(s); reports: inflect-agent-harness/5\n');
        expect(out).toContain(`dry run: a line that is not a report (line 2: length ${cut.length}, starts {, ends other, truncated)\n`);
        expect(out).toContain('dry run: a line that is not a report (line 3: length 15, starts letter, ends letter, unexpected token)\n');
        for (const text of ['leaked-app', 'stray-word', 'WARN', 'secretName']) {
            expect(out).not.toContain(text);
        }
    });
});
