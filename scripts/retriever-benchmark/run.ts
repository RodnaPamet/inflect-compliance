/**
 * Run the D-L4-3 retriever benchmark against TEI containers, and summarise.
 *
 *   npx tsx scripts/retriever-benchmark/run.ts bench --embed <candidate-id> --out <dir> --failures <dir>
 *   npx tsx scripts/retriever-benchmark/run.ts summarize --records <dir> --out <file>
 *   npx tsx scripts/retriever-benchmark/run.ts log-view --summary <file> --records <dir>
 *
 * Meant for `.github/workflows/retriever-benchmark.yml` on a GitHub-hosted
 * runner, never on the production VM (capacity rule: no new container there
 * before C1). It needs Docker; it starts one TEI container at a time on
 * 127.0.0.1, by digest, and removes it when the stage ends.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT LEAVES THE RUNNER
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The only outbound traffic is one Hub API request per model, carrying the
 * model id alone (`hub.ts`: which commit to load, and whether TEI CPU can
 * start it), and TEI downloading that commit's weights. Every text this
 * script sends goes to the container on loopback — `teiUrl` refuses any
 * other host — and the texts are the seed set's synthetic questions and seed
 * policy chunks. A record is written to a
 * directory the workflow uploads as an artifact; nothing here commits.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * A STAGE THAT CANNOT RUN IS A FAILURE FILE, NEVER A RECORD
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * A candidate TEI CPU refuses by its own source (`teiCpuRefusal`: Llama,
 * Mistral and Qwen2 models, unless their repository carries ONNX) is
 * refused BEFORE a container starts, with code `ENGINE_REFUSES_ON_CPU`; the
 * summary reports its comparison BLOCKED rather than spending runner hours to
 * learn it. Any other candidate that does not load writes a `STAGE_FAILED`
 * failure file naming the stage and the engine's last log lines. Either way
 * the other stages carry on and the process exits non-zero at the end. Nothing partial is written as a record:
 * `scoreRecord` would refuse it anyway, and a refused record in the records
 * artifact reads like a result.
 *
 * Plain `fetch` rather than `safeFetch`: this is a CI script talking to a
 * container on loopback, which `safeFetch` exists to refuse. The SSRF egress
 * population is `src/`, where tenant-influenced URLs live; nothing here takes
 * a URL from anyone.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';

import { readSeedSet } from './build-seed-set';
import {
    D_L4_3_RECALL_MARGIN,
    DEPLOYMENT_PROBE,
    EMBED_CANDIDATES,
    PROBE_BATCH,
    PROBE_SAMPLES,
    PROBE_WARMUP,
    RERANK_CANDIDATES,
    RERANK_DEPTH,
    RERANK_DEPTHS,
    DECIDED_EMBED_MODEL,
    TEI_CPU_IMAGE,
    embedCandidate,
    teiCpuRefusal,
    type EmbedCandidate,
    type RerankCandidate,
} from './candidates';
import type { CorpusChunk } from './corpus';
import { resolveHubRevision } from './hub';
import {
    RECALL_K,
    RECORD_SCHEMA,
    computeAggregates,
    decideD_L4_3,
    percentile,
    rerankChoices,
    scoreRecord,
    type BenchmarkRecord,
    type DeploymentProbe,
    type RerankChoice,
    type LatencyProbe,
    type RecordedAnswer,
    type RetrieverSeedSet,
    type ScoredPipeline,
} from './scoring';

const HOST_PORT = 18080;
const CONTAINER = 'retriever-benchmark-tei';
const READY_TIMEOUT_MS = 20 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
const CORPUS_BATCH = 32;
const COMMIT = /^[0-9a-f]{40}$/;

/** Only the loopback container. A different host is a bug, and a send of seed text elsewhere. */
export function teiUrl(base: string, route: string): string {
    const url = new URL(route, base);
    if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:') {
        throw new Error(`refusing to send benchmark text to ${url.origin}: only the loopback TEI container is allowed`);
    }
    return url.toString();
}

/** Top `n` corpus indices by dot product (vectors are unit length, so cosine). */
export function topByCosine(query: readonly number[], passages: readonly (readonly number[])[], n: number): number[] {
    const scored = passages.map((p, i) => {
        let dot = 0;
        for (let d = 0; d < query.length; d++) dot += query[d] * p[d];
        return { i, dot };
    });
    // Ties broken by corpus order so a rerun ranks identically.
    scored.sort((a, b) => b.dot - a.dot || a.i - b.i);
    return scored.slice(0, n).map((s) => s.i);
}

interface TeiInfo {
    readonly model_id?: string;
    readonly model_sha?: string | null;
    readonly max_input_length?: number;
}

class Tei {
    constructor(private readonly base = `http://127.0.0.1:${HOST_PORT}/`) {}

    private async post<T>(route: string, body: unknown): Promise<T> {
        const res = await fetch(teiUrl(this.base, route), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`TEI ${route} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
        return (await res.json()) as T;
    }

    async info(): Promise<TeiInfo> {
        const res = await fetch(teiUrl(this.base, 'info'), { signal: AbortSignal.timeout(30_000) });
        if (!res.ok) throw new Error(`TEI /info answered ${res.status}`);
        return (await res.json()) as TeiInfo;
    }

    async ready(): Promise<boolean> {
        try {
            const res = await fetch(teiUrl(this.base, 'health'), { signal: AbortSignal.timeout(5_000) });
            return res.ok;
        } catch {
            return false;
        }
    }

    embed(inputs: readonly string[]): Promise<number[][]> {
        return this.post<number[][]>('embed', { inputs, normalize: true, truncate: true });
    }

    rerank(query: string, texts: readonly string[]): Promise<Array<{ index: number; score: number }>> {
        return this.post('rerank', { query, texts, truncate: true, raw_scores: false });
    }

    async tokens(text: string): Promise<number | null> {
        try {
            const out = await this.post<unknown[][]>('tokenize', { inputs: [text], add_special_tokens: true });
            return Array.isArray(out?.[0]) ? out[0].length : null;
        } catch {
            return null;
        }
    }
}

function docker(args: string[]): string {
    return execFileSync('docker', args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function stopContainer(): void {
    try {
        docker(['rm', '-f', CONTAINER]);
    } catch {
        // Already gone.
    }
}

function logTail(): string {
    try {
        return execFileSync('docker', ['logs', '--tail', '40', CONTAINER], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
        return `docker logs failed: ${(e as Error).message}`;
    }
}

/**
 * The `docker run` arguments for one stage. The revision is REQUIRED and must
 * be a commit: TEI reports back only what it was given, so an engine started
 * without one could never be recorded.
 */
export function teiArgs(model: string, revision: string, cacheDir: string, withToken: boolean): string[] {
    if (!COMMIT.test(revision)) throw new Error(`refusing to start TEI for ${model} without a commit (got ${revision})`);
    const args = [
        'run', '-d', '--name', CONTAINER,
        '-p', `127.0.0.1:${HOST_PORT}:80`,
        '-v', `${cacheDir}:/data`,
    ];
    // Passed by NAME: docker reads the value from this process's environment,
    // so a token never appears in an argument list or a log.
    if (withToken) args.push('-e', 'HF_TOKEN');
    args.push(TEI_CPU_IMAGE, '--model-id', model, '--revision', revision, '--auto-truncate', '--max-client-batch-size', '64');
    return args;
}

/**
 * The `docker run` arguments for the deployment-shaped probe: the same engine
 * and model, under the limits and hardening `tei-embed` runs with in
 * production (`deploy/docker-compose.prod.yml`) and its port 8080, since a
 * container with every capability dropped cannot bind port 80. The memory
 * limit is generous on purpose: the probe measures the peak, it does not cap
 * it. The weights are already in the cache from the quality stage.
 */
export function teiDeploymentArgs(model: string, revision: string, cacheDir: string): string[] {
    if (!COMMIT.test(revision)) throw new Error(`refusing to start TEI for ${model} without a commit (got ${revision})`);
    const mem = `${DEPLOYMENT_PROBE.memoryMiB}m`;
    return [
        'run', '-d', '--name', CONTAINER,
        '--cpus', String(DEPLOYMENT_PROBE.cpus), '--cpu-shares', '512',
        '--memory', mem, '--memory-swap', mem,
        '--read-only', '--tmpfs', '/tmp:size=64m',
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--pids-limit', '256',
        '-p', `127.0.0.1:${HOST_PORT}:8080`,
        '-v', `${cacheDir}:/data`,
        TEI_CPU_IMAGE, '--model-id', model, '--revision', revision, '--port', '8080',
        '--auto-truncate', '--max-client-batch-size', '64',
    ];
}

/** The container's cgroup v2 `memory.peak` in MiB, or null where the runner does not expose it. */
function memoryPeakMiB(): number | null {
    try {
        const id = docker(['inspect', '-f', '{{.Id}}', CONTAINER]).trim();
        for (const dir of [`/sys/fs/cgroup/system.slice/docker-${id}.scope`, `/sys/fs/cgroup/docker/${id}`]) {
            const file = path.join(dir, 'memory.peak');
            if (fs.existsSync(file)) return Math.round(Number(fs.readFileSync(file, 'utf-8').trim()) / 1048576);
        }
    } catch {
        // Unreadable: reported as null, never as zero.
    }
    return null;
}

/** Thrown before any container starts, for a candidate TEI CPU refuses by its own source. */
class EngineRefusedError extends Error {}

/** The commit to load, resolved before the engine starts; refuses what TEI CPU cannot serve. */
async function commitFor(model: string, pinned: string | null): Promise<string> {
    const hub = await resolveHubRevision(model, pinned);
    const refusal = teiCpuRefusal(hub);
    if (refusal !== null) throw new EngineRefusedError(`TEI CPU refuses ${model}@${hub.sha}: ${refusal}`);
    return hub.sha;
}

async function startTei(
    model: string,
    revision: string,
    cacheDir: string,
    args: readonly string[] = teiArgs(model, revision, cacheDir, Boolean(process.env.HF_TOKEN)),
): Promise<{ tei: Tei; info: TeiInfo }> {
    stopContainer();
    docker([...args]);

    const tei = new Tei();
    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
        if (await tei.ready()) return { tei, info: await tei.info() };
        const state = docker(['inspect', '-f', '{{.State.Running}}', CONTAINER]).trim();
        if (state !== 'true') throw new Error(`TEI exited while loading ${model}`);
        await new Promise((r) => setTimeout(r, 5_000));
    }
    throw new Error(`TEI did not become ready for ${model} within ${READY_TIMEOUT_MS / 60000} minutes`);
}

async function timed<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> {
    const t0 = performance.now();
    const value = await fn();
    return { value, ms: Math.round((performance.now() - t0) * 1000) / 1000 };
}

async function probe(name: string, batch: number, tokensPerInput: number | null, fn: () => Promise<unknown>): Promise<LatencyProbe> {
    for (let i = 0; i < PROBE_WARMUP; i++) await fn();
    const samplesMs: number[] = [];
    for (let i = 0; i < PROBE_SAMPLES; i++) samplesMs.push((await timed(fn)).ms);
    return { name, batch, tokensPerInput, samplesMs };
}

/** Batch-of-32 inputs near the token lengths Phase 0.3 names, built from the set itself. */
async function probeInputs(tei: Tei, set: RetrieverSeedSet): Promise<{ queries: string[]; passages: string[]; qTok: number | null; pTok: number | null }> {
    const queries = set.cases.slice(0, PROBE_BATCH).map((c) => c.question);
    const passages: string[] = [];
    let cursor = 0;
    for (let i = 0; i < PROBE_BATCH; i++) {
        const words: string[] = [];
        // About 512 tokens of English policy text; the engine's own count is recorded.
        while (words.length < 400) {
            words.push(...set.corpus[cursor % set.corpus.length].text.split(/\s+/));
            cursor++;
        }
        passages.push(words.slice(0, 400).join(' '));
    }
    const mean = async (texts: string[]) => {
        const counts = await Promise.all(texts.map((t) => tei.tokens(t)));
        if (counts.some((c) => c === null)) return null;
        return (counts as number[]).reduce((a, b) => a + b, 0) / counts.length;
    };
    return { queries, passages, qTok: await mean(queries), pTok: await mean(passages) };
}

function environment(): BenchmarkRecord['environment'] {
    return {
        runner: process.env.GITHUB_ACTIONS === 'true' ? `github-hosted ${process.env.RUNNER_OS ?? ''}`.trim() : 'local',
        cpuModel: os.cpus()[0]?.model ?? 'unknown',
        cpus: os.cpus().length,
        memoryGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    };
}

/**
 * The revision a record names: the commit the engine was started with, once
 * `/info` confirms it loaded that model at that commit. `model_sha` is the
 * `--revision` echoed back, so a mismatch means the argument never reached
 * the engine; it is a failure, never a record naming something else.
 */
export function revisionOf(info: TeiInfo, model: string, started: string): string {
    if (info.model_id !== model) throw new Error(`TEI loaded ${String(info.model_id)}, not ${model}`);
    if (info.model_sha !== started) throw new Error(`TEI reports ${model} at ${String(info.model_sha)}, not the commit ${started} it was started with`);
    return started;
}

function writeJson(dir: string, name: string, value: unknown): string {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${name}.json`);
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
    return file;
}

function finalise(set: RetrieverSeedSet, record: Omit<BenchmarkRecord, 'aggregates'>): BenchmarkRecord {
    const scored = scoreRecord(set, record);
    if (!scored.ok) {
        throw new Error(`record would be refused: ${scored.problems.map((p) => `${p.code} ${p.detail}`).slice(0, 5).join('; ')}`);
    }
    return { ...record, aggregates: computeAggregates(set, record) };
}

/** About `chars` characters of the set's own policy text: the chunker's largest passage. */
export function passageOfChars(set: RetrieverSeedSet, start: number, chars: number): string {
    let out = '';
    for (let i = start; out.length < chars; i++) out += `${set.corpus[i % set.corpus.length].text} `;
    return out.slice(0, chars).trim();
}

/**
 * The reranker under production's limits (`DEPLOYMENT_PROBE`): one request of
 * `depth` passages per sample at each depth, then its memory high-water mark.
 * A probe that cannot run returns null and says why on stderr: the quality
 * records stand without it, and the summary shows the gap.
 */
async function deploymentProbe(
    rr: RerankCandidate,
    revision: string,
    cacheDir: string,
    set: RetrieverSeedSet,
): Promise<DeploymentProbe | null> {
    try {
        const { tei } = await startTei(rr.model, revision, cacheDir, teiDeploymentArgs(rr.model, revision, cacheDir));
        const question = set.cases[0].question;
        const probes: LatencyProbe[] = [];
        for (const depth of RERANK_DEPTHS) {
            const texts = Array.from({ length: depth }, (_, i) => passageOfChars(set, i * 7, DEPLOYMENT_PROBE.passageChars));
            for (let i = 0; i < DEPLOYMENT_PROBE.warmup; i++) await tei.rerank(question, texts);
            const samplesMs: number[] = [];
            for (let i = 0; i < DEPLOYMENT_PROBE.samples; i++) samplesMs.push((await timed(() => tei.rerank(question, texts))).ms);
            probes.push({ name: `rerank-1cpu-${depth}`, batch: depth, tokensPerInput: await tei.tokens(texts[0]), samplesMs });
        }
        return { cpus: DEPLOYMENT_PROBE.cpus, memoryLimitMiB: DEPLOYMENT_PROBE.memoryMiB, memoryPeakMiB: memoryPeakMiB(), probes };
    } catch (err) {
        process.stderr.write(`deployment probe of ${rr.model} could not run: ${(err as Error).message}\n${logTail()}\n`);
        return null;
    } finally {
        stopContainer();
    }
}

async function bench(embedId: string, outDir: string, failDir: string, cacheDir: string): Promise<number> {
    const root = path.resolve(__dirname, '../..');
    const set = readSeedSet(root);
    const cand: EmbedCandidate = embedCandidate(embedId);
    fs.mkdirSync(cacheDir, { recursive: true });
    let failures = 0;
    const fail = (stage: string, model: string, err: unknown) => {
        failures++;
        const name = stage === 'embed' ? embedId : `${embedId}+${stage}`;
        const refused = err instanceof EngineRefusedError;
        const failure: StageFailure = {
            stage,
            model,
            code: refused ? 'ENGINE_REFUSES_ON_CPU' : 'STAGE_FAILED',
            reason: (err as Error).message,
            // A refusal started no container, so there is no engine log to read.
            engineLog: refused ? null : logTail(),
            at: new Date().toISOString(),
        };
        writeJson(failDir, name, failure);
        process.stderr.write(`FAILED ${name}: ${(err as Error).message}\n`);
    };

    // ── Stage 1: embed the corpus and every question ────────────────────
    const depth = Math.max(RECALL_K, RERANK_DEPTH);
    let embedRanked: Array<{ caseId: string; indices: number[]; embedMs: number }>;
    let embedRecordBase: Omit<BenchmarkRecord, 'aggregates' | 'pipeline' | 'answers' | 'probes'>;
    let embedRef: BenchmarkRecord['pipeline']['embed'];
    try {
        const commit = await commitFor(cand.model, cand.revision);
        const { tei, info } = await startTei(cand.model, commit, cacheDir);
        embedRef = {
            model: cand.model,
            revision: revisionOf(info, cand.model, commit),
            parametersM: cand.parametersM,
            queryPrefix: cand.queryPrefix,
            passagePrefix: cand.passagePrefix,
        };
        const vectors: number[][] = [];
        for (let i = 0; i < set.corpus.length; i += CORPUS_BATCH) {
            const batch = set.corpus.slice(i, i + CORPUS_BATCH).map((c: CorpusChunk) => cand.passagePrefix + c.text);
            vectors.push(...(await tei.embed(batch)));
        }
        if (vectors.length !== set.corpus.length) throw new Error(`embedded ${vectors.length} of ${set.corpus.length} chunks`);
        embedRanked = [];
        for (const c of set.cases) {
            // One query per request, timed: the latency a user's search pays.
            const { value, ms } = await timed(() => tei.embed([cand.queryPrefix + c.question]));
            embedRanked.push({ caseId: c.id, indices: topByCosine(value[0], vectors, depth), embedMs: ms });
        }
        const inputs = await probeInputs(tei, set);
        const probes = [
            await probe('query-20', PROBE_BATCH, inputs.qTok, () => tei.embed(inputs.queries.map((q) => cand.queryPrefix + q))),
            await probe('passage-512', PROBE_BATCH, inputs.pTok, () => tei.embed(inputs.passages.map((p) => cand.passagePrefix + p))),
        ];
        embedRecordBase = {
            schema: RECORD_SCHEMA,
            set: { id: set.id, version: set.version, contentHash: set.contentHash },
            engine: { image: TEI_CPU_IMAGE },
            environment: environment(),
            ranAt: new Date().toISOString(),
        };
        const record = finalise(set, {
            ...embedRecordBase,
            pipeline: { embed: embedRef, rerank: null, rerankDepth: null },
            answers: embedRanked.map((r) => ({
                caseId: r.caseId,
                ranked: r.indices.map((i) => set.corpus[i].id),
                stageMs: { embed: r.embedMs },
            })),
            probes,
        });
        process.stdout.write(`wrote ${writeJson(outDir, embedId, record)} recall@10=${record.aggregates?.recallAt10}\n`);
    } catch (err) {
        fail('embed', cand.model, err);
        stopContainer();
        return failures;
    }
    stopContainer();

    // ── Stage 2: each reranker over this embedder's top hits, at each depth ─
    // One record per (reranker, depth). A cross-encoder scores each passage
    // against the question alone, so the pools are prefixes of one another;
    // each depth is still asked and timed on its own, because its latency is
    // what the decision weighs.
    for (const rr of RERANK_CANDIDATES as readonly RerankCandidate[]) {
        try {
            const commit = await commitFor(rr.model, rr.revision);
            const { tei, info } = await startTei(rr.model, commit, cacheDir);
            const rerankRef = { model: rr.model, revision: revisionOf(info, rr.model, commit), parametersM: rr.parametersM };
            const byDepth = new Map<number, RecordedAnswer[]>();
            for (const depth of RERANK_DEPTHS) {
                const answers: RecordedAnswer[] = [];
                for (const r of embedRanked) {
                    const c = set.cases.find((x) => x.id === r.caseId)!;
                    const pool = r.indices.slice(0, depth);
                    const { value, ms } = await timed(() => tei.rerank(c.question, pool.map((i) => set.corpus[i].text)));
                    if (value.length !== pool.length) throw new Error(`reranker returned ${value.length} of ${pool.length} for ${c.id}`);
                    const order = [...value].sort((a, b) => b.score - a.score || a.index - b.index);
                    answers.push({
                        caseId: r.caseId,
                        ranked: order.map((o) => set.corpus[pool[o.index]].id),
                        stageMs: { embed: r.embedMs, rerank: ms },
                    });
                }
                byDepth.set(depth, answers);
            }
            const probeQuery = set.cases[0].question;
            const probeTexts = set.corpus.slice(0, PROBE_BATCH).map((x) => x.text);
            const probes = [await probe('rerank-32', PROBE_BATCH, null, () => tei.rerank(probeQuery, probeTexts))];
            stopContainer();

            const deployment = await deploymentProbe(rr, rerankRef.revision, cacheDir, set);
            for (const depth of RERANK_DEPTHS) {
                const record = finalise(set, {
                    ...embedRecordBase,
                    ranAt: new Date().toISOString(),
                    pipeline: { embed: embedRef, rerank: rerankRef, rerankDepth: depth },
                    answers: byDepth.get(depth)!,
                    probes,
                    deployment,
                });
                process.stdout.write(`wrote ${writeJson(outDir, `${embedId}+${rr.id}@${depth}`, record)} recall@10=${record.aggregates?.recallAt10}\n`);
            }
        } catch (err) {
            fail(rr.id, rr.model, err);
        }
        stopContainer();
    }
    return failures;
}

/** What a stage that could not run leaves in the failures directory. */
export interface StageFailure {
    readonly stage: string;
    readonly model: string;
    /** ENGINE_REFUSES_ON_CPU: refused before start by `teiCpuRefusal`. STAGE_FAILED: anything else. */
    readonly code: 'ENGINE_REFUSES_ON_CPU' | 'STAGE_FAILED';
    readonly reason: string;
    readonly engineLog: string | null;
    readonly at: string;
}

export interface Summary {
    readonly set: { readonly id: string; readonly contentHash: string };
    readonly records: ReadonlyArray<{
        readonly file: string;
        readonly ok: boolean;
        readonly problems: readonly string[];
        readonly pipeline: string;
        readonly recallAt10: number | null;
        readonly bgRecallAt10: number | null;
        readonly mrrAt10: number | null;
        readonly embedP50: number | null;
        readonly embedP95: number | null;
        readonly rerankP50: number | null;
        readonly rerankP95: number | null;
        /** The pool the reranker re-ordered; null without one. */
        readonly rerankDepth: number | null;
        /** The deployment-shaped probe at this record's depth: one CPU core, `DEPLOYMENT_PROBE`. */
        readonly rerank1CpuP50: number | null;
        readonly rerank1CpuP95: number | null;
        readonly memoryPeakMiB: number | null;
    }>;
    /** D-L4-3 per reranker group; a reranked group is one reranker at one pool depth. */
    readonly decisions: ReadonlyArray<ReturnType<typeof decideD_L4_3>[number] & { readonly rerankDepth: number | null }>;
    /** The smaller-pieces table for the embedder D-L4-3 kept (owner, 2026-12-11). */
    readonly rerankChoices: { readonly embedModel: string; readonly choices: readonly RerankChoice[] };
}

export function summarise(
    set: RetrieverSeedSet,
    files: ReadonlyArray<{ file: string; record: BenchmarkRecord }>,
    failures: readonly StageFailure[] = [],
): Summary {
    const pipelines: ScoredPipeline[] = [];
    const records = files.map(({ file, record }) => {
        const scored = scoreRecord(set, record);
        const depth = record.pipeline.rerank ? record.pipeline.rerankDepth : null;
        const name = `${record.pipeline.embed.model}${record.pipeline.rerank ? ` + ${record.pipeline.rerank.model} @${String(depth)}` : ''}`;
        const a = scored.aggregates;
        if (scored.ok && a) {
            pipelines.push({
                embedModel: record.pipeline.embed.model,
                rerankModel: record.pipeline.rerank?.model ?? null,
                rerankDepth: depth,
                parametersM: record.pipeline.embed.parametersM + (record.pipeline.rerank?.parametersM ?? 0),
                recallAt10: a.recallAt10,
                bgRecallAt10: a.byLocale.bg?.recallAt10 ?? null,
            });
        }
        const deployed = scored.ok && depth !== null ? record.deployment?.probes.find((p) => p.name === `rerank-1cpu-${depth}`) : undefined;
        return {
            file,
            ok: scored.ok,
            problems: scored.problems.map((p) => `${p.code}: ${p.detail}`),
            pipeline: name,
            recallAt10: a?.recallAt10 ?? null,
            bgRecallAt10: a?.byLocale.bg?.recallAt10 ?? null,
            mrrAt10: a?.mrrAt10 ?? null,
            embedP50: a?.embedMs.p50 ?? null,
            embedP95: a?.embedMs.p95 ?? null,
            rerankP50: a?.rerankMs?.p50 ?? null,
            rerankP95: a?.rerankMs?.p95 ?? null,
            rerankDepth: depth,
            rerank1CpuP50: deployed ? percentile(deployed.samplesMs, 50) : null,
            rerank1CpuP95: deployed ? percentile(deployed.samplesMs, 95) : null,
            memoryPeakMiB: scored.ok ? (record.deployment?.memoryPeakMiB ?? null) : null,
        };
    });
    const embedModels = EMBED_CANDIDATES.map((c) => c.model);
    const refused = new Set(failures.filter((x) => x.code === 'ENGINE_REFUSES_ON_CPU').map((x) => x.model));
    const rerankModels = RERANK_CANDIDATES.map((r) => r.model);
    // D-L4-3's rule, unchanged, once without a reranker and once per pool depth.
    const decisions = [
        ...decideD_L4_3(pipelines.filter((p) => p.rerankModel === null), embedModels, [null], D_L4_3_RECALL_MARGIN, refused).map((d) => ({
            ...d,
            rerankDepth: null,
        })),
        ...RERANK_DEPTHS.flatMap((depth) =>
            decideD_L4_3(
                pipelines.filter((p) => p.rerankModel !== null && p.rerankDepth === depth),
                embedModels,
                rerankModels,
                D_L4_3_RECALL_MARGIN,
                refused,
            ).map((d) => ({ ...d, rerankDepth: depth })),
        ),
    ];
    const choices = rerankChoices(
        pipelines,
        DECIDED_EMBED_MODEL,
        Object.fromEntries(RERANK_CANDIDATES.map((r) => [r.model, r.parametersM])),
        D_L4_3_RECALL_MARGIN,
    );
    return {
        set: { id: set.id, contentHash: set.contentHash },
        records,
        decisions,
        rerankChoices: { embedModel: DECIDED_EMBED_MODEL, choices },
    };
}

export function summaryMarkdown(s: Summary): string {
    const f = (n: number | null, d = 3) => (n === null ? '—' : n.toFixed(d));
    const lines = [
        `## Retriever benchmark (D-L4-3)`,
        ``,
        `Set \`${s.set.id}\` \`${s.set.contentHash}\`. Figures recomputed from each record's raw answers.`,
        ``,
        `| pipeline | ok | recall@10 | recall@10 (bg) | MRR@10 | embed p50 ms | embed p95 ms | rerank p50 ms | rerank p95 ms | 1-CPU rerank p50 ms | 1-CPU rerank p95 ms | peak MiB |`,
        `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
        ...s.records.map((r) =>
            `| ${r.pipeline} | ${r.ok ? 'yes' : `no: ${r.problems[0] ?? ''}`} | ${f(r.recallAt10)} | ${f(r.bgRecallAt10)} | ${f(r.mrrAt10)} | ${f(r.embedP50, 1)} | ${f(r.embedP95, 1)} | ${f(r.rerankP50, 1)} | ${f(r.rerankP95, 1)} | ${f(r.rerank1CpuP50, 0)} | ${f(r.rerank1CpuP95, 0)} | ${r.memoryPeakMiB ?? '—'} |`,
        ),
        ``,
        `### Smaller pieces: every reranker and pool for ${s.rerankChoices.embedModel}`,
        ``,
        `Within the margin of the best reranked pipeline, overall and on the Bulgarian slice; the one-core latency each pool must meet is D-L4-10's, which the owner sets.`,
        ``,
        `| reranker | pool | params M | recall@10 | recall@10 (bg) | within margin |`,
        `| --- | --- | --- | --- | --- | --- |`,
        ...s.rerankChoices.choices.map((c) =>
            `| ${c.rerankModel} | ${c.rerankDepth} | ${c.rerankParametersM} | ${f(c.recallAt10)} | ${f(c.bgRecallAt10)} | ${c.withinMargin ? 'yes' : 'no'} |`,
        ),
        ``,
        `### Decision rule: the smallest pipeline within ${s.decisions[0]?.margin ?? D_L4_3_RECALL_MARGIN} recall@10 of the best, overall and on the Bulgarian slice`,
        ``,
        ...s.decisions.map((d) =>
            `- reranker ${d.rerankModel ?? 'none'}${d.rerankDepth === null ? '' : ` @${d.rerankDepth}`}: **${d.status}**` +
            (d.chosen ? ` — choose ${d.chosen.embedModel} (${f(d.chosen.recallAt10)}, bg ${f(d.chosen.bgRecallAt10)}); best ${d.best?.embedModel} (${f(d.best?.recallAt10 ?? null)}), best bg ${f(d.bestBg)}` : '') +
            (d.missing.length ? `; no scored record for ${d.missing.join(', ')}` : '') +
            (d.blockedBy.length ? `; the engine refuses ${d.blockedBy.join(', ')} on CPU, so this comparison needs another engine` : ''),
        ),
        ``,
        `A proposal for the owner, not a decision: D-L4-3 is initialled by a person.`,
    ];
    return `${lines.join('\n')}\n`;
}

/**
 * The summary's figures as one compact JSON document for the JOB LOG (owner
 * decision 2026-11-13: tooling that reads job logs cannot read a step summary
 * or an artifact). Per pipeline: recall@10 overall and on the Bulgarian slice,
 * latency, the declared size the decision compares, and the runner's memory as
 * the record states it; per reranker group: the pipeline D-L4-3 keeps.
 *
 * No figure is new: every value is the summary's or a record's own. Memory is
 * the RUNNER's total RAM (`environment.memoryGb`); no record measures a
 * pipeline's footprint, so none is reported. A record file that is absent or
 * unreadable leaves its size and runner null rather than failing the log.
 */
export function summaryLogView(
    s: Summary,
    recordsByFile: Readonly<Record<string, Pick<BenchmarkRecord, 'pipeline' | 'environment'> | null | undefined>>,
) {
    const name = (embedModel: string, rerankModel: string | null) => `${embedModel}${rerankModel ? ` + ${rerankModel}` : ''}`;
    return {
        set: s.set,
        pipelines: s.records.map((r) => {
            const rec = recordsByFile[r.file] ?? null;
            return {
                pipeline: r.pipeline,
                ok: r.ok,
                ...(r.ok ? {} : { problem: r.problems[0] ?? null }),
                recallAt10: r.recallAt10,
                bgRecallAt10: r.bgRecallAt10,
                embedMs: { p50: r.embedP50, p95: r.embedP95 },
                rerankMs: r.rerankP50 === null && r.rerankP95 === null ? null : { p50: r.rerankP50, p95: r.rerankP95 },
                rerank1CpuMs: r.rerank1CpuP50 === null ? null : { p50: r.rerank1CpuP50, p95: r.rerank1CpuP95 },
                memoryPeakMiB: r.memoryPeakMiB,
                parametersM: rec ? rec.pipeline.embed.parametersM + (rec.pipeline.rerank?.parametersM ?? 0) : null,
                runner: rec ? { cpuModel: rec.environment.cpuModel, cpus: rec.environment.cpus, memoryGb: rec.environment.memoryGb } : null,
            };
        }),
        rerankChoices: s.rerankChoices,
        kept: s.decisions.map((d) => ({
            reranker: d.rerankModel ?? 'none',
            rerankDepth: d.rerankDepth,
            status: d.status,
            kept: d.chosen ? name(d.chosen.embedModel, d.chosen.rerankModel) : null,
            recallAt10: d.chosen?.recallAt10 ?? null,
            bgRecallAt10: d.chosen?.bgRecallAt10 ?? null,
            best: d.best ? name(d.best.embedModel, d.best.rerankModel) : null,
            margin: d.margin,
            missing: d.missing,
            blockedBy: d.blockedBy,
        })),
    };
}

function arg(name: string): string {
    const i = process.argv.indexOf(`--${name}`);
    const v = i >= 0 ? process.argv[i + 1] : undefined;
    if (!v) throw new Error(`--${name} is required`);
    return v;
}

async function main(): Promise<void> {
    const cmd = process.argv[2];
    if (cmd === 'bench') {
        const failures = await bench(arg('embed'), arg('out'), arg('failures'), path.resolve('.retriever-cache'));
        process.exit(failures > 0 ? 1 : 0);
    }
    if (cmd === 'summarize') {
        const root = path.resolve(__dirname, '../..');
        const set = readSeedSet(root);
        const dir = arg('records');
        const files = fs.existsSync(dir)
            ? fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.json')).sort()
            : [];
        const failIdx = process.argv.indexOf('--failures');
        const failDir = failIdx >= 0 ? process.argv[failIdx + 1] : undefined;
        const failureFiles = failDir && fs.existsSync(failDir)
            ? fs.readdirSync(failDir, { recursive: true }).map(String).filter((f) => f.endsWith('.json')).sort()
            : [];
        const summary = summarise(
            set,
            files.map((file) => ({ file, record: JSON.parse(fs.readFileSync(path.join(dir, file), 'utf-8')) as BenchmarkRecord })),
            failureFiles.map((f) => JSON.parse(fs.readFileSync(path.join(failDir as string, f), 'utf-8')) as StageFailure),
        );
        fs.writeFileSync(arg('out'), `${JSON.stringify(summary, null, 2)}\n`);
        process.stdout.write(summaryMarkdown(summary));
        return;
    }
    if (cmd === 'log-view') {
        const summary = JSON.parse(fs.readFileSync(arg('summary'), 'utf-8')) as Summary;
        const dir = arg('records');
        const recordsByFile: Record<string, BenchmarkRecord | null> = {};
        for (const r of summary.records) {
            try {
                recordsByFile[r.file] = JSON.parse(fs.readFileSync(path.join(dir, r.file), 'utf-8')) as BenchmarkRecord;
            } catch {
                recordsByFile[r.file] = null;
            }
        }
        // Valid JSON, one pipeline and one kept pipeline per line.
        const v = summaryLogView(summary, recordsByFile);
        const J = (x: unknown) => JSON.stringify(x);
        process.stdout.write(
            `{"set": ${J(v.set)},\n"pipelines": [\n${v.pipelines.map(J).join(',\n')}\n],\n"rerankChoices": {"embedModel": ${J(v.rerankChoices.embedModel)}, "choices": [\n${v.rerankChoices.choices.map(J).join(',\n')}\n]},\n"kept": [\n${v.kept.map(J).join(',\n')}\n]}\n`,
        );
        return;
    }
    throw new Error('usage: run.ts bench --embed <id> --out <dir> --failures <dir> | summarize --records <dir> [--failures <dir>] --out <file> | log-view --summary <file> --records <dir>');
}

if (require.main === module) {
    main().catch((e: unknown) => {
        process.stderr.write(`${(e as Error).stack ?? String(e)}\n`);
        process.exit(1);
    });
}
