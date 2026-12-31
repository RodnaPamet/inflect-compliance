/**
 * postgres-pgvector's image is the official postgres:16-alpine plus pgvector at
 * a pinned tag and commit, built and scanned before it is published, on the
 * cadence the owner chose (vector store Phase 1.1; D-L4-1 2026-11-11, D-L4-8
 * 2026-11-12).
 *
 * Each assertion is one an easy edit would undo with nothing failing at build:
 * a base moved to Debian (which changes the collation under the production
 * volume), a base pinned by digest (which reverses the 2026-10-10 decision and
 * freezes the patches the tag delivers), pgvector built for the runner's CPU, a
 * toolchain left in the image, a publish that stops gating, or a schedule that
 * stops rebuilding. Parsed (YAML, Dockerfile instructions), so each is on a
 * value rather than a needle in a file.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

import { repoRelativeFiles } from '../helpers/repo-files';

const REPO_ROOT = path.resolve(__dirname, '../..');
const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf-8');

const DOCKERFILE = 'deploy/postgres/Dockerfile';
const SMOKE = 'deploy/postgres/smoke.sh';
const PUBLISH = '.github/workflows/postgres-pgvector-image.yml';
const OURS = 'ghcr.io/rodnapamet/postgres-pgvector';
/** pgvector v0.8.7, released 2026-10-01: the tag and the commit it names. */
const PGVECTOR_VERSION = 'v0.8.7';
const PGVECTOR_COMMIT = 'f37c13f68b57d2c3472b2214fbcff699d6d34876';
/** The Go that rebuilds gosu, by tag and digest (1.27.5, 2026-12-17). */
const GO_BUILDER = 'golang:1.27.5-alpine@sha256:5f45016684b61f62471a0fb44e9f5db16a4583df2cd2897c8e601123415c124d';
/** gosu 1.19, the release upstream ships: the tag and the commit it names. */
const GOSU_VERSION = '1.19';
const GOSU_COMMIT = '6456aaa0f3c854d199d0f037f068eb97515b7513';

/** Dockerfile instructions: comments dropped, continuations joined. */
function instructions(src: string): { op: string; args: string }[] {
    const joined = src
        .split('\n')
        .filter((l) => !/^\s*#/.test(l))
        .join('\n')
        .replace(/\\\n/g, ' ');
    return joined
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
        .map((l) => {
            const m = /^(\S+)\s+(.*)$/.exec(l);
            return { op: (m?.[1] ?? l).toUpperCase(), args: m?.[2] ?? '' };
        });
}

type Step = { name?: string; uses?: string; run?: string; with?: Record<string, unknown> };
type Job = { if?: string; steps: Step[]; needs?: unknown; outputs?: Record<string, string> };
type Workflow = {
    on?: unknown;
    true?: unknown;
    permissions?: Record<string, string>;
    env?: Record<string, string>;
    jobs: Record<string, Job>;
};

const loadWorkflow = (rel: string): Workflow => yaml.load(read(rel)) as Workflow;
/** js-yaml reads a bare `on:` key as the boolean `true`. */
const triggersOf = (wf: Workflow): Record<string, unknown> =>
    (wf.on ?? wf.true ?? {}) as Record<string, unknown>;
const gateOf = (job: Job): Step | undefined =>
    job.steps.find((s) => (s.name ?? '').startsWith('Gate: Trivy scan of the postgres-pgvector image'));

describe('deploy/postgres/Dockerfile — postgres:16-alpine plus pinned pgvector, and nothing else', () => {
    const ops = instructions(read(DOCKERFILE));

    it('is a gosu build stage, then FROM, COPY, two ARGs, one RUN and the dictionary layer (the scan is not vacuous)', () => {
        expect(ops.map((o) => o.op)).toEqual([
            'FROM', 'ARG', 'ARG', 'RUN', 'FROM', 'COPY', 'ARG', 'ARG', 'RUN', 'COPY', 'RUN', 'COPY',
        ]);
    });

    it('builds the final stage FROM the official 16-alpine TAG: same musl, no digest (2026-10-10, D-L4-8)', () => {
        expect(ops[4].args).toBe('postgres:16-alpine');
    });

    it('rebuilds gosu with a pinned Go, at the release upstream ships, verified by commit, without cgo', () => {
        expect(ops[0].args).toBe(`${GO_BUILDER} AS gosu-build`);
        expect(ops[1].args).toBe(`GOSU_VERSION=${GOSU_VERSION}`);
        expect(ops[2].args).toBe(`GOSU_COMMIT=${GOSU_COMMIT}`);
        const commands = ops[3].args.split('&&').map((c) => c.trim().replace(/\s+/g, ' '));
        expect(commands).toEqual([
            'set -eux',
            'apk add --no-cache git',
            'git clone --quiet --depth 1 --branch "${GOSU_VERSION}" https://github.com/tianon/gosu.git /src/gosu',
            'test "$(git -C /src/gosu rev-parse HEAD)" = "${GOSU_COMMIT}"',
            'cd /src/gosu',
            'CGO_ENABLED=0 go build -trimpath -buildvcs=false -ldflags "-d -w" -o /out/gosu .',
            '/out/gosu --version',
            '/out/gosu nobody true',
        ]);
        // Over the upstream binary, so the entrypoint's `gosu` and the su-exec symlink both resolve to it.
        expect(ops[5].args).toBe('--from=gosu-build /out/gosu /usr/local/bin/gosu');
    });

    it('pins pgvector by tag and by the commit that tag names', () => {
        expect(ops[6].args).toBe(`PGVECTOR_VERSION=${PGVECTOR_VERSION}`);
        expect(ops[7].args).toBe(`PGVECTOR_COMMIT=${PGVECTOR_COMMIT}`);
    });

    it('upgrades Alpine packages, then fetches, verifies, builds portably, installs and removes the toolchain in one layer', () => {
        const commands = ops[8].args.split('&&').map((c) => c.trim().replace(/\s+/g, ' '));
        expect(commands).toEqual([
            'set -eux',
            // Alpine fixes the upstream 16-alpine image has not picked up yet (#5790).
            'apk upgrade --no-cache',
            'apk add --no-cache --virtual .pgvector-build build-base git',
            'git clone --quiet --depth 1 --branch "${PGVECTOR_VERSION}" https://github.com/pgvector/pgvector.git /tmp/pgvector',
            'test "$(git -C /tmp/pgvector rev-parse HEAD)" = "${PGVECTOR_COMMIT}"',
            'make -C /tmp/pgvector OPTFLAGS="" with_llvm=no',
            'make -C /tmp/pgvector OPTFLAGS="" with_llvm=no install',
            'rm -rf /tmp/pgvector',
            'apk del --no-network .pgvector-build',
        ]);
    });
    it('installs the Bulgarian dictionary into the server\'s tsearch_data, hash-checked, and leaves nothing behind (owner decision 813)', () => {
        expect(ops[9].args).toBe('tsearch_data/bulgarian.dict tsearch_data/bulgarian.affix /tmp/tsearch/');
        const commands = ops[10].args.split('&&').map((c) => c.trim().replace(/\s+/g, ' '));
        // The hashes are held to the record by tests/guards/postgres-dictionary-pinned.test.ts.
        expect(commands.map((c) => (c.startsWith('printf ') ? 'printf <the recorded hashes> | sha256sum -c -' : c))).toEqual([
            'set -eux',
            'cd /tmp/tsearch',
            'printf <the recorded hashes> | sha256sum -c -',
            'install -m 0644 -o root -g root bulgarian.dict bulgarian.affix "$(pg_config --sharedir)/tsearch_data/"',
            'cd /',
            'rm -rf /tmp/tsearch',
        ]);
        expect(ops[11].args).toBe(
            'tsearch_data/LICENSE-MPL-2.0.txt tsearch_data/Copyright_spell.txt tsearch_data/README.md /usr/share/doc/postgres-pgvector/bgoffice-bulgarian/',
        );
    });
});

describe('deploy/postgres/smoke.sh — the extension loads and a cosine query answers', () => {
    const src = read(SMOKE);

    it('expects the version the Dockerfile pins', () => {
        expect(/^PGVECTOR_VERSION="([^"]*)"$/m.exec(src)?.[1]).toBe(PGVECTOR_VERSION.slice(1));
    });

    it('creates the extension, queries by cosine distance, through HNSW with iterative scans', () => {
        for (const needle of [
            'CREATE EXTENSION vector;',
            'USING hnsw (embedding vector_cosine_ops)',
            'SET hnsw.iterative_scan = strict_order;',
        ]) {
            expect(src.split('\n').filter((l) => l.includes(needle))).toHaveLength(1);
        }
    });

    it('requires the rebuilt gosu: the builder\'s Go, read from the Dockerfile, and a working switch to postgres', () => {
        const goLine = src.split('\n').filter((l) => l.startsWith('GO_VERSION=$(sed'));
        expect(goLine).toHaveLength(1);
        expect(src.split('\n').filter((l) => l.includes('*"($GO_VERSION on "*) ;;'))).toHaveLength(1);
        expect(src.split('\n').filter((l) => l.includes('gosu postgres id -un'))).toHaveLength(1);
        expect(src.split('\n').filter((l) => l.includes('readlink /usr/local/bin/su-exec'))).toHaveLength(1);
    });

    it('refuses an image that is not musl or still carries the toolchain', () => {
        expect(src.split('\n').filter((l) => l.includes("ls /lib/ld-musl-*.so.1"))).toHaveLength(1);
        expect(/^for tool in (.*); do$/m.exec(src)?.[1].split(' ')).toEqual(['gcc', 'cc', 'make', 'git']);
    });

    it('creates the search extensions and stems the Bulgarian fixtures through the image\'s dictionary', () => {
        for (const needle of [
            'CREATE EXTENSION pg_trgm;',
            'CREATE EXTENSION btree_gin;',
            'CREATE EXTENSION btree_gist;',
            'CREATE TEXT SEARCH DICTIONARY smoke_bulgarian (TEMPLATE = ispell, DictFile = bulgarian, AffFile = bulgarian);',
            "expected_stems=$'книга задача срок работя задача run щъркелоподобни\\n3'",
        ]) {
            expect(src.split('\n').filter((l) => l.includes(needle))).toHaveLength(1);
        }
    });

    it('is executable, as both workflows invoke it directly', () => {
        expect(fs.statSync(path.join(REPO_ROOT, SMOKE)).mode & 0o111).not.toBe(0);
    });
});

describe('the publish workflow — weekly, on an upstream digest move and on dispatch, gated before it pushes', () => {
    const wf = loadWorkflow(PUBLISH);
    const decide = wf.jobs.decide;
    const job = wf.jobs['build-scan-push'];

    it('is triggered by a person or the schedule, never by a push or a pull request', () => {
        expect(Object.keys(triggersOf(wf)).sort()).toEqual(['schedule', 'workflow_dispatch']);
    });

    it('runs a weekly rebuild and a daily digest check, and the weekly cron is the one decide names', () => {
        const crons = (triggersOf(wf).schedule as { cron: string }[]).map((c) => c.cron);
        expect(crons).toHaveLength(2);
        const weekly = crons.find((c) => /^\d+ \d+ \* \* \d$/.test(c));
        const daily = crons.find((c) => /^\d+ \d+ \* \* \*$/.test(c));
        expect(weekly).toBeDefined();
        expect(daily).toBeDefined();
        const run = decide.steps.find((s) => s.name === 'Read the upstream and published base digests')?.run ?? '';
        expect(run.includes(`[ "\${SCHEDULE}" = "${weekly}" ]`)).toBe(true);
        // A moved upstream digest rebuilds; an unreadable one fails rather than skipping.
        expect(run.includes('[ "${PUBLISHED}" != "${UPSTREAM_DIGEST}" ]')).toBe(true);
        expect(run.includes('could not read the upstream')).toBe(true);
    });

    it('holds read access to the code and write access to packages, nothing more', () => {
        expect(wf.permissions).toEqual({ contents: 'read', packages: 'write' });
    });

    it('publishes from main only, and only when decide says so', () => {
        expect(decide.if).toBe("github.ref == 'refs/heads/main'");
        expect(job.needs).toEqual(['decide']);
        expect(job.if).toBe("github.ref == 'refs/heads/main' && needs.decide.outputs.build == 'true'");
    });

    it('builds without pushing, smoke-tests, gates, and only then pushes', () => {
        const names = job.steps.map((s) => s.name ?? s.uses ?? '');
        const at = (prefix: string) => names.findIndex((n) => n.startsWith(prefix));
        expect(at('Build the postgres-pgvector image')).toBeGreaterThan(-1);
        expect(job.steps[at('Build the postgres-pgvector image')].with?.push).toBe(false);
        expect(at('Smoke-test the postgres-pgvector image')).toBeGreaterThan(at('Build the postgres-pgvector image'));
        expect(at('Gate: Trivy scan')).toBeGreaterThan(at('Smoke-test the postgres-pgvector image'));
        expect(at('Push the scanned image')).toBeGreaterThan(at('Gate: Trivy scan'));
    });

    it('builds from deploy/postgres/ on exactly the upstream digest decide read, and labels it', () => {
        const build = job.steps.find((s) => (s.name ?? '').startsWith('Build the postgres-pgvector image'));
        expect(build?.with?.context).toBe('deploy/postgres');
        expect(build?.with?.file).toBe(DOCKERFILE);
        expect(String(build?.with?.['build-contexts']).trim()).toBe(
            'postgres:16-alpine=docker-image://${{ env.UPSTREAM }}@${{ needs.decide.outputs.upstream_digest }}',
        );
        expect(String(build?.with?.labels)).toContain(
            'org.opencontainers.image.base.digest=${{ needs.decide.outputs.upstream_digest }}',
        );
        expect(wf.env?.UPSTREAM).toBe('docker.io/library/postgres:16-alpine');
    });

    it('pushes the moving line tag and an immutable per-build tag to our package', () => {
        expect(`ghcr.io/${wf.env?.IMAGE_NAME}`).toBe(OURS);
        expect(wf.env?.LINE_TAG).toBe('16-alpine');
        const push = job.steps.find((s) => s.name === 'Push the scanned image')?.run ?? '';
        const pushes = push.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('docker push'));
        // The immutable tag first: a failure between the two leaves the line where it was.
        expect(pushes).toEqual(['docker push "${BUILD_TAG}"', 'docker push "${LINE}"']);
        expect(push.includes('BUILD_TAG="${REGISTRY}/${IMAGE_NAME}:${LINE_TAG}-pgvector${PGVECTOR}-$(date -u +%Y%m%d)-${GITHUB_SHA::9}"')).toBe(true);
        expect(push.includes(':latest')).toBe(false);
    });
});

describe('the gate is the same in CI and in the publish', () => {
    const ci = loadWorkflow('.github/workflows/ci.yml');
    const ciJob = ci.jobs['postgres-image'];
    const publishJob = loadWorkflow(PUBLISH).jobs['build-scan-push'];

    it('CI builds the same Dockerfile and runs the same smoke test', () => {
        const runs = ciJob.steps.map((s) => s.run ?? '').join('\n');
        expect(runs.split(/\s+/)).toEqual(expect.arrayContaining([DOCKERFILE, 'deploy/postgres']));
        expect(ciJob.steps.some((s) => (s.run ?? '').startsWith(SMOKE))).toBe(true);
    });

    it.each([
        ['ci.yml', () => gateOf(ciJob)],
        ['postgres-pgvector-image.yml', () => gateOf(publishJob)],
    ])('%s blocks on CRITICAL,HIGH with fixes, with the repository\'s exemptions', (_, gate) => {
        const w = gate()?.with ?? {};
        expect(w['exit-code']).toBe('1');
        expect(w.severity).toBe('CRITICAL,HIGH');
        expect(w['ignore-unfixed']).toBe(true);
        expect(w['vuln-type']).toBe('os,library');
        expect(w.trivyignores).toBe('.trivyignore');
    });

    it('CI runs it whenever deploy/postgres/ changes, and never in the merge queue', () => {
        expect(ciJob.if).toBe("${{ github.event_name != 'merge_group' && needs.changes.outputs.postgres_image == 'true' }}");
        const filter = ci.jobs.changes.steps.find((s) => s.uses?.startsWith('dorny/paths-filter'));
        const filters = yaml.load(String(filter?.with?.filters)) as Record<string, string[]>;
        expect(filters.postgres_image).toEqual(expect.arrayContaining(['deploy/postgres/**', PUBLISH]));
    });
});

/**
 * Vector store 1.2: every Postgres moves together. The extension migration
 * (1.3) runs `CREATE EXTENSION vector` in `prisma migrate deploy`, so a single
 * Postgres left on the official image — a CI shard, a DAST run, a root
 * Compose file — fails that migration the day it lands. The rule is therefore
 * on the WHOLE population: every Compose service and every workflow service
 * container whose image is a Postgres runs our line tag, and the official
 * image appears only as the Dockerfile's base.
 */
describe('every Postgres the repository runs is the postgres-pgvector line tag', () => {
    const LINE = `${OURS}:16-alpine`;
    const files = repoRelativeFiles();
    /** A Postgres image, however it is spelled: the official one, ours, the Debian pgvector, Bitnami. */
    const isPostgresImage = (image: string): boolean => {
        const repository = image.split('@')[0].replace(/:[^/:]*$/, '');
        const last = repository.split('/').pop() ?? '';
        return /postgres|pgvector/.test(last);
    };

    type Svc = { image?: unknown };
    const composeRefs = files
        .filter((f) => /(^|\/)docker-compose[^/]*\.ya?ml$/.test(f))
        .flatMap((rel) =>
            Object.entries((yaml.load(read(rel)) as { services?: Record<string, Svc> }).services ?? {}).map(
                ([name, svc]) => ({ where: `${rel}: ${name}`, image: String(svc.image ?? '') }),
            ),
        )
        .filter((r) => isPostgresImage(r.image));
    const workflowRefs = files
        .filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f))
        .flatMap((rel) => {
            const wf = yaml.load(read(rel)) as { jobs?: Record<string, { services?: Record<string, Svc>; container?: unknown }> };
            return Object.entries(wf.jobs ?? {}).flatMap(([jobId, job]) => [
                ...Object.entries(job.services ?? {}).map(([name, svc]) => ({
                    where: `${rel}: ${jobId}.services.${name}`,
                    image: String(svc.image ?? ''),
                })),
                ...(job.container === undefined
                    ? []
                    : [{
                        where: `${rel}: ${jobId}.container`,
                        image: String(typeof job.container === 'string' ? job.container : (job.container as Svc).image ?? ''),
                    }]),
            ]);
        })
        .filter((r) => isPostgresImage(r.image));

    it('finds the Postgres services it governs (the scan is not vacuous)', () => {
        expect(composeRefs.map((r) => r.where).sort()).toEqual([
            'deploy/docker-compose.prod.yml: postgres',
            'deploy/security-copy/docker-compose.yml: postgres',
            'docker-compose.prod.yml: db',
            'docker-compose.staging.yml: postgres',
            'docker-compose.test.yml: postgres-test',
            'docker-compose.yml: postgres',
        ]);
        // ci.yml three times, and agent-evals, dast, dast-full, garak,
        // integration-stress, load-test, mobile-audit, pm-launch-load and
        // rag-eval once each, and pm-perf twice (its plan checks and, since
        // A41b, its latency run).
        expect(workflowRefs.length).toBe(14);
        expect(new Set(workflowRefs.map((r) => r.where.split(':')[0])).size).toBe(11);
    });

    it('every one of them runs the line tag, by tag (D-L4-8), never latest, a digest or another image', () => {
        const off = [...composeRefs, ...workflowRefs].filter((r) => r.image !== LINE);
        expect(off.map((r) => `${r.where}: ${r.image}`)).toEqual([]);
    });

    it('the official image is a base in exactly two places, and the second is NOT a database', () => {
        /*
            TWO ENTRIES since 2026-12-08, and the distinction is the whole
            reason the second is allowed.

            This suite's subject is "every Postgres the repository RUNS" — the
            product's data. That is one line: `deploy/postgres/Dockerfile`, the
            official 16-alpine plus pgvector, by TAG rather than digest so the
            weekly rebuild delivers the tag's patches (owner decision
            2026-10-10), and holding the collation stable under the production
            volume.

            `deploy/collector/Dockerfile` (#5331) is not that. It is the
            cloud-posture collector's SANDBOX image, and its Postgres is an
            ephemeral in-sandbox query engine: the steampipe_postgres FDW runs
            inside a backend, it listens on NO tcp port, its PGDATA is created
            by `initdb` at start-up under the one writable scratch path and dies
            with the sandbox. Nothing is ever stored in it, so neither the
            collation argument nor the patch-delivery argument reaches it.

            It is pinned to 15 BY THE ARTEFACT, not by preference: the FDW ships
            as `steampipe_postgres_<provider>.pg14` and `.pg15` only, and its own
            installer refuses a mismatched major. And it is pinned by DIGEST
            rather than tag — the opposite of the decision above — because its
            base patches arrive through the `apt-get upgrade` in that Dockerfile
            and its weekly rebuild, which is the tei-embed shape rather than this
            one.

            Exact equality is kept, so a THIRD official-Postgres base still
            fails here and has to argue for itself.
        */
        const froms = files
            .filter((f) => /(^|\/)Dockerfile($|\.)/.test(f))
            .flatMap((rel) =>
                instructions(read(rel))
                    .filter((o) => o.op === 'FROM' && isPostgresImage(o.args.split(/\s+/)[0]))
                    .map((o) => `${rel}: ${o.args.split(/\s+/)[0]}`),
            );
        expect(froms.sort()).toEqual(
            [
                `${DOCKERFILE}: postgres:16-alpine`,
                // The collector's sandbox image. Its digest is held by
                // tests/guards/collector-image.test.ts, which also asserts the
                // major, so this list does not have to carry a 64-character
                // literal that every base bump would have to edit in two places.
                ...files
                    .filter((f) => f === 'deploy/collector/Dockerfile')
                    .flatMap((rel) =>
                        instructions(read(rel))
                            .filter((o) => o.op === 'FROM' && isPostgresImage(o.args.split(/\s+/)[0]))
                            .map((o) => `${rel}: ${o.args.split(/\s+/)[0]}`),
                    ),
            ].sort(),
        );
    });

    it('detector proof: the classifier sees every spelling of a Postgres image and nothing else', () => {
        for (const image of [
            'postgres:16-alpine',
            'docker.io/library/postgres:17',
            `${LINE}`,
            `${OURS}@sha256:${'a'.repeat(64)}`,
            'pgvector/pgvector:0.8.7-pg16-bookworm',
            'bitnami/postgresql:16',
        ]) {
            expect(isPostgresImage(image)).toBe(true);
        }
        for (const image of ['redis:7-alpine', 'edoburu/pgbouncer:latest', 'node:24-alpine']) {
            expect(isPostgresImage(image)).toBe(false);
        }
    });
});
