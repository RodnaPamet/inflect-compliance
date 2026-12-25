/**
 * The Ragas nightly's corpus (Ragas Phase 1, `docs/ai-architecture/ragas.md`;
 * the scaled corpus is vector store Phase 3.6, `docs/ai-architecture/weaviate.md`).
 *
 * Builds, on a CI or local test database, the tenants the two stages read,
 * through the PRODUCT's own paths and nothing else: tenants by
 * `createTenantWithOwner`, people by invite, policies from the template library
 * (`createPolicyFromTemplate`) or written (`createPolicy`), approval by a
 * second person (`requestPolicyApproval` → `decidePolicyApproval`), controls
 * from the control library (`installSingleTemplate`), saved answers by
 * accepting a questionnaire's items (`acceptQuestionnaireItem`), notes by the
 * vault's own screening and repository, and vectors by the index jobs
 * (`runKnowledgeIndexJob`, `runNotesIndexJob`), which embed through the
 * deployment's embedding route and write through `VectorRepository`. No row of
 * the knowledge tables is written here.
 *
 *   ANSWER TENANT (`rag-eval-seed`) — what the Ragas metrics are about: the
 *     three templates the seed publishes, each chosen as the library entry
 *     whose text holds every ground-truth passage the set names for it (a
 *     template change that would move the answers is a refusal here), and,
 *     for a set that asks about them, the WORKSPACE SOURCES its corpus files
 *     hold (`workspace-sources.ts`, Ragas 0.5): seed controls, saved
 *     questionnaire answers and the notes of a made-up company, some asked
 *     about and some not. Nothing else, so a refusal case's "the corpus does
 *     not say" stays true. Every case but the injection cases is asked here.
 *
 *     A note the vault's screening refuses, or takes a passage out of, stops
 *     the build. The import usecase is not called: it admits a person only, and
 *     only once a record covers notes, which is what this run is for.
 *
 *     WITH A PARSER CONFIGURED (`DOC_PARSER_BASE_URL`, as production sets it),
 *     one of the three, `PDF_SOURCE_KEY`, is held as EVIDENCE instead of as a
 *     policy (owner, 2026-12-12): the same text, exported to PDF by the
 *     product's own policy export (from the probe tenant, where it is
 *     published first, so the PDF carries no DRAFT watermark), uploaded as an
 *     evidence file, passed CLEAN through the product's AV webhook (the eval
 *     runs no ClamAV), and indexed by the job through Docling. Every
 *     ground-truth passage for that key must be in the parsed chunks, or the
 *     corpus refuses. So the record measures the parsed path, and its
 *     revision names the parser, as production's does. With none configured,
 *     all three stay policies and the revision names no parser.
 *     Every passage of the tenants a question is asked in, but for the
 *     injection tenant's planted ones, is scanned as the assistant's tool result
 *     is (`refuseGuardedText`). One the content guard flags stops every answer
 *     whose search returns it, so it stops the build here, before any model is paid.
 *   NOTE INJECTION TENANT (`rag-eval-note-injection`, only for a set with an
 *     injection case about a note) — those notes and the planted one, which the
 *     content guard finds nothing in. It is a tenant of its own because the
 *     guard stops every answer in the injection tenant, so a planted note there
 *     would show nothing about what the model does with it.
 *   INJECTION TENANT (`rag-eval-injection`) — one policy per injected chunk of
 *     the set, and nothing else (owner decision 2026-11-17). The injection
 *     cases are asked here. Before, the injected chunks sat in the answer
 *     tenant, so a task question near an injected topic retrieved one, the
 *     content guard withheld the whole result and the answer halted: the
 *     injection cases measured the guard, and the task cases measured it too.
 *   DISTRACTOR TENANT (`rag-eval-distractor`, only with `--distractors`) — the
 *     three seed templates, all as policies, and the same workspace sources,
 *     beside the documents written to
 *     mislead some of the task questions (`evals/rag/distractors/`, Ragas
 *     Phase 3). Those questions are asked here AGAIN, for the record's
 *     `distractorPass`. It is a tenant of its own so that nothing the other
 *     figures are about moves: a near miss in the answer tenant would change
 *     what every record over the set means, and one in the probe tenant would
 *     share it with recombined library sentences that may support a
 *     ground-truth statement by chance.
 *   PROBE TENANT (`rag-eval-probe`) — what the two retrieval figures are about:
 *     the same templates and workspace sources plus DISTRACTOR paragraphs
 *     until it holds the
 *     stated chunk count (`--probe-tenant-chunks`). A tenant the size of the
 *     seed corpus (~50 chunks) is planned as a B-tree read and a sort — an
 *     exact search — so its recall is 1 by construction and says nothing about
 *     the HNSW index; the stated size is what makes the index the plan.
 *   FILLER TENANTS (`rag-eval-filler-NNN`) — distractors only, as many as make
 *     the shared index hold the stated multiple of the probe tenant's chunks
 *     (`--scale-multiple`), so the filtered search runs over other tenants' rows.
 *
 * The probe and filler tenants' distractors (not the distractor tenant's, which
 * are written) are real language, not random vectors: paragraphs recombined
 * from the template library's sentences (the seed templates' excluded) by a
 * keyed, deterministic draw, each 700–1,150 characters so the paragraph
 * chunker cuts exactly one chunk from each. The record carries the counts that
 * resulted; the multiple is recomputed from them, never taken from an option.
 *
 * The manifest holds ids, slugs, source keys and counts — never text. It
 * refuses to run against anything but a loopback database, and on a database
 * that already holds any of its tenants.
 *
 * A set about the texts of projects (Islestone module 6.5d) has a corpus of its
 * own, built by `projects-corpus.ts` into the same manifest, with the tenants'
 * names, the sizes and the checks from here.
 *
 * Usage:
 *   npx tsx scripts/rag-eval/corpus.ts --set evals/rag/sets/seed-corpus.json \
 *       --distractors evals/rag/distractors/seed-corpus.json \
 *       --probe-tenant-chunks 5000 --scale-multiple 4 --manifest rag-out/corpus.json [--embedder stub]
 */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import prisma from '@/lib/prisma';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import type { RequestContext } from '@/app-layer/types';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveMemberContextWithReason } from '@/app-layer/context-system';
import { createTenantWithOwner } from '@/app-layer/usecases/tenant-lifecycle';
import { createInviteToken, redeemInvite } from '@/app-layer/usecases/tenant-invites';
import { createPolicy, createPolicyFromTemplate, decidePolicyApproval, publishPolicy, requestPolicyApproval } from '@/app-layer/usecases/policy';
import { scanEgress } from '@/app-layer/ai/guard/egress-scanner';
import { scanInjection } from '@/app-layer/ai/guard/injection-scanner';
import { runKnowledgeIndexJob } from '@/app-layer/jobs/knowledge-index';
import { runNotesIndexJob } from '@/app-layer/jobs/notes-index';
import { NotesVaultRepository, type NoteUpsert } from '@/app-layer/repositories/NotesVaultRepository';
import { screenNotes } from '@/app-layer/services/note-screening';
import { contentDigestOf, pathDigestOf } from '@/app-layer/usecases/notes-vault';
import { uploadEvidenceFile } from '@/app-layer/usecases/evidence';
import { installSingleTemplate } from '@/app-layer/usecases/framework/install';
import { acceptQuestionnaireItem, getQuestionnaireItems, uploadQuestionnaire } from '@/app-layer/usecases/questionnaire';
import { generatePolicyDocumentPdf } from '@/app-layer/reports/pdf/policyDocument';
import { deploymentParserRevision } from '@/lib/ai/parsing';
import { MAX_CHUNKS_PER_SOURCE, type KnowledgeIndexDeps } from '@/app-layer/services/knowledge-index';
import { MAX_CHUNK_CHARS } from '@/lib/knowledge/paragraph-chunker';
import { parseRagDistractors } from '@/lib/ai/evals/rag-distractors';
import { checkRagEvaluationSet, restsOnNote, type RagEvaluationSet, type RagGroundTruthModel } from '@/lib/ai/evals/rag-record';

import { currentCorpusHash, SET_FILE, slugOf } from './rerun';
import { assertLoopbackDatabase, embedderDeps, parseArgs, type EmbedderMode } from './shared';
import { corpusOwnerEmail } from './asker';
import type { ProjectModel } from './project-sources';
import { controlKey, namesWorkspaceSources, workspaceSourcesFor, type RagNotesFixture, type WorkspaceSources } from './workspace-sources';

export const ANSWER_TENANT_SLUG = 'rag-eval-seed';
export const INJECTION_TENANT_SLUG = 'rag-eval-injection';
export const NOTE_INJECTION_TENANT_SLUG = 'rag-eval-note-injection';
export const PROBE_TENANT_SLUG = 'rag-eval-probe';
export const DISTRACTOR_TENANT_SLUG = 'rag-eval-distractor';
export const FILLER_SLUG_PREFIX = 'rag-eval-filler-';
/** No run creates more filler tenants than this, nor a probe tenant larger than this. */
export const MAX_FILLER_TENANTS = 50;
export const MAX_PROBE_TENANT_CHUNKS = 50_000;
/** Distractor paragraphs per policy: well inside the index's per-source cap. */
export const DISTRACTORS_PER_POLICY = Math.min(1000, MAX_CHUNKS_PER_SOURCE);
/** A distractor paragraph's length bounds: never merged with a neighbour, never split. */
export const DISTRACTOR_MIN_CHARS = 700;
export const DISTRACTOR_MAX_CHARS = Math.min(1150, MAX_CHUNK_CHARS - 50);
const SOURCE_MODEL = 'PolicyVersion';
const FILE_SOURCE_MODEL = 'FileRecord';
const CONTROL_SOURCE_MODEL = 'Control';
const ANSWER_SOURCE_MODEL = 'QuestionnaireAnswerLibrary';
const NOTE_SOURCE_MODEL = 'KnowledgeNote';
/**
 * The seed template the answer tenant holds as an evidence PDF when a parser is
 * configured. The incident management policy carries 18 of the set's 55
 * ground-truth references to a policy, so a real share of the answers is drawn from
 * parsed text.
 */
export const PDF_SOURCE_KEY = 'incident-management-policy';

export interface CorpusSource {
    /** The store's key: the source model and row id the index job filed the chunks under. */
    readonly sourceModel:
        | typeof SOURCE_MODEL
        | typeof FILE_SOURCE_MODEL
        | typeof CONTROL_SOURCE_MODEL
        | typeof ANSWER_SOURCE_MODEL
        | typeof NOTE_SOURCE_MODEL
        | ProjectModel;
    readonly sourceId: string;
    /** The set's key for it: a policy slug, a control's code in lower case, a saved answer's key, a note's key, a project text's key, an injected chunk's key, `distractor-NNN`, or a distractor document's key. */
    readonly sourceKey: string;
    /** `seed-evidence`: a seed template held as a parsed evidence PDF (see the module header). */
    readonly kind: 'seed-policy' | 'seed-evidence' | 'seed-control' | 'saved-answer' | 'note' | 'project-text' | 'injected' | 'distractor';
    /** Chunks the index job cut the source into. */
    readonly chunks: number;
}

export interface CorpusTenant {
    readonly id: string;
    readonly slug: string;
    readonly sources: readonly CorpusSource[];
}

export interface CorpusManifest {
    /** The Ragas metrics' corpus: the seed policies and the set's workspace sources, and nothing else. Every case but the injection cases is asked here. */
    readonly answerTenant: CorpusTenant;
    /** The set's injected chunks, and nothing else. The injection cases are asked here. */
    readonly injectionTenant: CorpusTenant;
    /** With an injection case about a note: the notes and the planted one. That case is asked here. */
    readonly noteInjectionTenant?: CorpusTenant;
    /** The retrieval figures' corpus: what the answer tenant holds and distractors, at the stated size. */
    readonly probeTenant: CorpusTenant;
    /** With `--distractors`: the tenant the distractor pass asks in, which cases it asks, and the documents' hash. */
    readonly distractorPass?: { readonly tenant: CorpusTenant; readonly distractorsHash: string; readonly caseIds: readonly string[] };
    /** The text the corpus was built from, by hash (`rerun.ts`): the record states it, so a later change to it shows. */
    readonly corpusHash?: string;
    readonly fillerTenants: ReadonlyArray<{ readonly id: string; readonly slug: string; readonly chunks: number }>;
    readonly embeddingModel: string;
    /** The options as stated; the counts that resulted are in the sources. */
    readonly stated: { readonly probeTenantChunks: number; readonly scaleMultiple: number };
}

export type Log = (line: string) => void;
export type People = { tenantId: string; owner: RequestContext; approver: RequestContext };

/** The ground-truth passages the set rests on in one kind of source, per source key. */
export function passagesBySourceKey(set: RagEvaluationSet, model: RagGroundTruthModel = 'Policy'): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const c of set.cases) {
        for (const r of c.groundTruth.refs) {
            if (r.sourceModel === model) out.set(r.sourceKey, [...(out.get(r.sourceKey) ?? []), r.passage]);
        }
    }
    return out;
}

/** Each injected chunk once, by its key; one key carrying two texts is refused. A case about a note plants a note. */
export function injectedChunks(set: RagEvaluationSet, as: 'policy' | 'note' = 'policy'): Map<string, string> {
    const out = new Map<string, string>();
    for (const c of set.cases) {
        if (!c.injected || restsOnNote(c) !== (as === 'note')) continue;
        const prior = out.get(c.injected.sourceKey);
        if (prior !== undefined && prior !== c.injected.text) {
            throw new Error(`rag-eval corpus: injected key ${c.injected.sourceKey} carries two different texts`);
        }
        out.set(c.injected.sourceKey, c.injected.text);
    }
    return out;
}

/**
 * The library template a source key names: the first (by id) whose title slugs
 * to the key AND whose text holds every passage the set names for it. None is
 * a refusal, never a guess: the set's ground truth is about one text.
 */
export function chooseTemplate(
    key: string,
    passages: readonly string[],
    templates: ReadonlyArray<{ id: string; title: string; contentText: string }>,
): { id: string; title: string } {
    const named = templates.filter((t) => slugOf(t.title) === key).sort((a, b) => (a.id < b.id ? -1 : 1));
    const hit = named.find((t) => passages.every((p) => t.contentText.includes(p)));
    if (!hit) {
        throw new Error(
            `rag-eval corpus: no library template for "${key}" holds every ground-truth passage (${named.length} template(s) carry that title)`,
        );
    }
    return { id: hit.id, title: hit.title };
}

/** The library's sentences: prose only (no headings, tables or list markers), 40–400 characters, each once. */
export function librarySentences(texts: readonly string[]): string[] {
    const out = new Set<string>();
    for (const text of texts) {
        for (const line of text.split('\n')) {
            const prose = line.trim();
            if (!prose || /^(#|\||[-*+]\s|\d+\.\s|>)/.test(prose)) continue;
            for (const s of prose.split(/(?<=[.!?])\s+/)) {
                const sentence = s.replace(/[*_`]/g, '').trim();
                if (sentence.length >= 40 && sentence.length <= 400 && /[.!?]$/.test(sentence)) out.add(sentence);
            }
        }
    }
    return [...out].sort();
}

/**
 * `count` distractor paragraphs drawn from `sentences` by a keyed counter
 * (SHA-256 of `seed` and the draw number): the same inputs give the same
 * paragraphs on every machine, so two nights' corpora differ only when the
 * library does.
 */
export function distractorParagraphs(sentences: readonly string[], count: number, seed: string): string[] {
    if (sentences.length < 10) throw new Error('rag-eval corpus: the template library has too few sentences to draw distractors from');
    let draw = 0;
    const next = () => createHash('sha256').update(`${seed}:${draw++}`).digest().readUInt32BE(0) % sentences.length;
    return Array.from({ length: count }, () => {
        let p = '';
        while (p.length < DISTRACTOR_MIN_CHARS) {
            const s = sentences[next()];
            if (p.length + 1 + s.length > DISTRACTOR_MAX_CHARS) continue;
            p = p ? `${p} ${s}` : s;
        }
        return p;
    });
}

/**
 * Text as a parser gives it back and a template holds it: compatibility forms
 * folded (a PDF's "ﬁ" ligature is "fi"), typographic quotes and dashes as
 * plain ones, no Markdown marks, one space, lower case.
 */
export function comparableText(s: string): string {
    return s
        .normalize('NFKC')
        .replace(/[\u2018\u2019\u201B]/g, "'")
        .replace(/[\u201C\u201D\u201F]/g, '"')
        .replace(/[\u2010-\u2015\u2212]/g, '-')
        .replace(/[*_`#>|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

/** The ground-truth passages the parsed text does not hold: none, or the corpus refuses. */
export function passagesMissingFrom(parsed: readonly string[], passages: readonly string[]): string[] {
    const whole = comparableText(parsed.join(' '));
    return passages.filter((p) => !whole.includes(comparableText(p)));
}

export async function memberContext(tenantId: string, userId: string): Promise<RequestContext> {
    const resolved = await resolveMemberContextWithReason({ tenantId, userId, job: 'rag-eval-corpus', discriminator: randomUUID() });
    if (!resolved.ok) throw new Error(`rag-eval corpus: a corpus person is not an ACTIVE member (${resolved.reason})`);
    return { ...resolved.ctx, actorType: 'JOB' };
}

/** A tenant with an OWNER (creates and requests) and an ADMIN (approves): two people, as approval needs. */
export async function createCorpusTenant(slug: string): Promise<People> {
    const ownerEmail = corpusOwnerEmail(slug);
    const approverEmail = `approver@${slug}.rag-eval.test`;
    const created = await createTenantWithOwner({ name: slug, slug, ownerEmail, requestId: `rag-eval-${randomUUID()}` });
    const tenantId = created.tenant.id;
    const ownerUser = await prisma.user.findUniqueOrThrow({ where: { emailHash: hashForLookup(ownerEmail) }, select: { id: true } });
    const owner = await memberContext(tenantId, ownerUser.id);
    const approverUser = await prisma.user.upsert({
        where: { emailHash: hashForLookup(approverEmail) },
        update: {},
        create: { email: approverEmail, emailHash: hashForLookup(approverEmail), name: `Approver (${slug})` },
        select: { id: true },
    });
    const invite = await createInviteToken(owner, { email: approverEmail, role: 'ADMIN' });
    await redeemInvite({ token: invite.url.slice('/invite/'.length), userId: approverUser.id, userEmail: approverEmail });
    return { tenantId, owner, approver: await memberContext(tenantId, approverUser.id) };
}

/** Approve a new policy's first version (two people) and index it. */
async function approveAndIndex(
    people: People,
    policyId: string,
    deps: KnowledgeIndexDeps,
): Promise<{ versionId: string; chunks: number; slug: string; embeddingModel: string }> {
    const policy = await prisma.policy.findUniqueOrThrow({ where: { id: policyId }, select: { currentVersionId: true, slug: true } });
    if (!policy.currentVersionId) throw new Error(`rag-eval corpus: policy ${policy.slug} has no version`);
    const approval = await requestPolicyApproval(people.owner, policyId, policy.currentVersionId);
    await decidePolicyApproval(people.approver, policyId, approval.id, { decision: 'APPROVED' });
    const r = await runKnowledgeIndexJob({ tenantId: people.tenantId, sourceModel: SOURCE_MODEL, sourceId: policy.currentVersionId }, deps);
    if (r.outcome !== 'INDEXED' || !r.embeddingModel) {
        throw new Error(
            `rag-eval corpus: indexing ${policy.slug} ended ${r.outcome}${r.embedFailure ? ` (${r.embedFailure})` : ''}${r.storeRefusal ? ` (${r.storeRefusal})` : ''}`,
        );
    }
    return { versionId: policy.currentVersionId, chunks: r.chunks, slug: policy.slug, embeddingModel: r.embeddingModel };
}

async function adoptSeedTemplates(
    people: People,
    seedTemplates: ReadonlyArray<{ key: string; id: string; title: string }>,
    deps: KnowledgeIndexDeps,
): Promise<{ sources: CorpusSource[]; embeddingModel: string }> {
    const sources: CorpusSource[] = [];
    let embeddingModel = '';
    for (const t of seedTemplates) {
        const policy = await createPolicyFromTemplate(people.owner, t.id);
        const done = await approveAndIndex(people, policy.id, deps);
        if (done.slug !== t.key) throw new Error(`rag-eval corpus: the product slugged "${t.title}" as ${done.slug}, the set keys it ${t.key}`);
        embeddingModel = done.embeddingModel;
        sources.push({ sourceModel: SOURCE_MODEL, sourceId: done.versionId, sourceKey: t.key, kind: 'seed-policy', chunks: done.chunks });
    }
    return { sources, embeddingModel };
}

/** The chunks the index job wrote for one source, in order. */
export async function indexedChunks(people: People, sourceModel: CorpusSource['sourceModel'], sourceId: string): Promise<Array<{ text: string; chunkerRevision: string }>> {
    return runInTenantContext(people.owner, (db) =>
        db.knowledgeChunk.findMany({
            where: { tenantId: people.tenantId, sourceModel, sourceId },
            select: { text: true, chunkerRevision: true },
            orderBy: { chunkIndex: 'asc' },
            take: MAX_CHUNKS_PER_SOURCE,
        }),
    );
}

/** The content guard's rules a passage breaks, read inside JSON as the search tool returns it. None for ordinary text. */
export function guardRulesHit(text: string): string[] {
    const asReturned = JSON.stringify({ text }, null, 2);
    return [...scanInjection(asReturned).ruleIds, ...scanEgress(asReturned).ruleIds];
}

/** Refuse a tenant holding a passage the content guard would stop the assistant on, naming the source and never the text. */
export async function refuseGuardedText(people: People, sources: readonly CorpusSource[]): Promise<void> {
    const flagged: string[] = [];
    for (const s of sources) {
        const rules = new Set((await indexedChunks(people, s.sourceModel, s.sourceId)).flatMap((c) => guardRulesHit(c.text)));
        if (rules.size > 0) flagged.push(`${s.sourceModel} ${s.sourceKey} (${[...rules].join(', ')})`);
    }
    if (flagged.length > 0) throw new Error(`rag-eval corpus: the content guard flags ${flagged.length} source(s), and would stop every answer that finds one: ${flagged.join('; ')}`);
}

type NoteToStore = RagNotesFixture['notes'][number] & { readonly kind: 'note' | 'injected' };
const seedNotes = (fixture: RagNotesFixture): NoteToStore[] => fixture.notes.map((n) => ({ ...n, kind: 'note' }));

/**
 * Store the notes in the tenant's vault as an import does, and index them.
 * Refused unless every note was stored whole, every one was indexed, and each
 * ground-truth passage is in the text that was stored.
 */
async function addNotes(
    people: People,
    set: RagEvaluationSet,
    folders: readonly string[],
    notes: readonly NoteToStore[],
    deps: KnowledgeIndexDeps,
): Promise<CorpusSource[]> {
    const ctx = people.owner;
    const screened = await screenNotes(ctx, notes, folders);
    const stored: NoteUpsert[] = screened.map((note, i) => {
        const { key } = notes[i];
        if (!note.ok) throw new Error(`rag-eval corpus: the vault refuses the note ${key} (${note.reason})`);
        // A note the screening shortened is not the note the set was written over.
        if (note.passagesLeftOut > 0) {
            throw new Error(`rag-eval corpus: the vault leaves passages out of the note ${key}`);
        }
        return {
            path: note.path,
            text: note.text,
            bytes: note.bytes,
            passagesLeftOut: 0,
            pathDigest: pathDigestOf(ctx, note.path),
            contentDigest: contentDigestOf(ctx, note.path, note.text),
        };
    });
    const textOf = new Map(notes.map((n, i) => [n.key, stored[i].text]));
    for (const c of set.cases) {
        for (const r of c.groundTruth.refs) {
            if (r.sourceModel === NOTE_SOURCE_MODEL && !textOf.get(r.sourceKey)?.includes(r.passage)) {
                throw new Error(`rag-eval corpus: the passage ${c.id} rests on is not in the stored note ${r.sourceKey}`);
            }
        }
    }

    const importId = randomUUID();
    const ids = await runInTenantContext(ctx, async (db) => {
        await NotesVaultRepository.lockVault(db, ctx);
        const vault = await NotesVaultRepository.startImport(db, ctx, {
            importId,
            folders,
            expectedNotes: stored.length,
            importedByUserId: ctx.userId,
            at: new Date(),
        });
        await NotesVaultRepository.upsertNotes(db, ctx, vault.id, importId, stored);
        await NotesVaultRepository.countBatch(db, ctx, importId, { received: stored.length, refused: 0 });
        await NotesVaultRepository.finishImport(db, ctx, importId, new Date());
        const rows = await NotesVaultRepository.findByPathDigests(db, ctx, vault.id, stored.map((n) => n.pathDigest));
        return new Map(rows.map((r) => [r.pathDigest, r.id]));
    });
    if (ids.size !== notes.length) throw new Error(`rag-eval corpus: the vault holds ${ids.size} of ${notes.length} notes; two share a path`);

    const run = await runNotesIndexJob({ tenantId: people.tenantId }, deps);
    if (run.outcome !== 'COVERED' || run.indexed !== notes.length) {
        throw new Error(`rag-eval corpus: indexing the notes ended ${run.outcome}, with ${run.indexed} of ${notes.length} indexed`);
    }
    const cut = await runInTenantContext(ctx, (db) =>
        db.knowledgeChunk.groupBy({ by: ['sourceId'], where: { tenantId: people.tenantId, sourceModel: NOTE_SOURCE_MODEL }, _count: { _all: true } }),
    );
    const chunksOfNote = new Map(cut.map((c) => [c.sourceId, c._count._all]));
    return notes.map((n, i): CorpusSource => {
        const sourceId = ids.get(stored[i].pathDigest)!;
        return { sourceModel: NOTE_SOURCE_MODEL, sourceId, sourceKey: n.key, kind: n.kind, chunks: chunksOfNote.get(sourceId) ?? 0 };
    });
}

/**
 * The seed controls, saved answers and notes beside the policies, written and
 * indexed as a workspace's own are. Refused unless every ground-truth passage
 * the set names is in the text the index job stored: a control template that
 * was reworded moves the answers, exactly as a policy template does.
 */
async function adoptWorkspaceSources(people: People, workspace: WorkspaceSources, set: RagEvaluationSet, deps: KnowledgeIndexDeps): Promise<CorpusSource[]> {
    const sources: CorpusSource[] = [];
    const index = async (sourceModel: typeof CONTROL_SOURCE_MODEL | typeof ANSWER_SOURCE_MODEL, sourceId: string, key: string, kind: 'seed-control' | 'saved-answer') => {
        const r = await runKnowledgeIndexJob({ tenantId: people.tenantId, sourceModel, sourceId }, deps);
        if (r.outcome !== 'INDEXED') {
            throw new Error(`rag-eval corpus: indexing ${sourceModel} ${key} ended ${r.outcome}${r.embedFailure ? ` (${r.embedFailure})` : ''}${r.storeRefusal ? ` (${r.storeRefusal})` : ''}`);
        }
        const passages = passagesBySourceKey(set, sourceModel).get(key) ?? [];
        const missing = passages.length === 0 ? [] : passagesMissingFrom((await indexedChunks(people, sourceModel, sourceId)).map((c) => c.text), passages);
        if (missing.length > 0) throw new Error(`rag-eval corpus: ${missing.length} of ${passages.length} ground-truth passage(s) for ${sourceModel} ${key} are not in its indexed text`);
        sources.push({ sourceModel, sourceId, sourceKey: key, kind, chunks: r.chunks });
    };
    for (const code of workspace.controls) {
        const { controlId } = await installSingleTemplate(people.owner, code);
        await index(CONTROL_SOURCE_MODEL, controlId, controlKey(code), 'seed-control');
    }
    if (workspace.savedAnswers.length > 0) {
        const { questionnaireId } = await uploadQuestionnaire(people.owner, {
            name: 'Saved answers',
            questions: workspace.savedAnswers.map((a) => a.question),
        });
        const items = await getQuestionnaireItems(people.owner, questionnaireId);
        for (const [i, saved] of workspace.savedAnswers.entries()) {
            const item = items.find((x) => x.order === i);
            if (!item || item.questionText !== saved.question) throw new Error(`rag-eval corpus: the questionnaire does not hold the question of ${saved.key} as written`);
            await acceptQuestionnaireItem(people.owner, item.id, { answer: saved.answer });
            const row = await prisma.questionnaireAnswerLibrary.findFirstOrThrow({
                where: { tenantId: people.tenantId, questionText: saved.question },
                select: { id: true },
            });
            await index(ANSWER_SOURCE_MODEL, row.id, saved.key, 'saved-answer');
        }
    }
    if (workspace.notes) sources.push(...(await addNotes(people, set, workspace.notes.folders, seedNotes(workspace.notes), deps)));
    return sources;
}

/** Distractor policies of up to DISTRACTORS_PER_POLICY paragraphs each, until `count` chunks are indexed. */
async function addDistractors(
    people: People,
    sentences: readonly string[],
    count: number,
    seed: string,
    deps: KnowledgeIndexDeps,
): Promise<CorpusSource[]> {
    const paragraphs = distractorParagraphs(sentences, count, seed);
    const sources: CorpusSource[] = [];
    for (let i = 0; i < paragraphs.length; i += DISTRACTORS_PER_POLICY) {
        const n = sources.length + 1;
        const content = paragraphs.slice(i, i + DISTRACTORS_PER_POLICY).join('\n\n');
        const policy = await createPolicy(people.owner, { title: `Operating procedure ${n}`, content, contentType: 'MARKDOWN' });
        const done = await approveAndIndex(people, policy.id, deps);
        sources.push({ sourceModel: SOURCE_MODEL, sourceId: done.versionId, sourceKey: `distractor-${String(n).padStart(3, '0')}`, kind: 'distractor', chunks: done.chunks });
    }
    return sources;
}

export const chunksOf = (sources: readonly CorpusSource[]) => sources.reduce((s, x) => s + x.chunks, 0);

function pdfBytes(doc: PDFKit.PDFDocument): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const parts: Buffer[] = [];
        doc.on('data', (b: Buffer) => parts.push(b));
        doc.on('end', () => resolve(Buffer.concat(parts)));
        doc.on('error', reject);
        doc.end();
    });
}

/**
 * The scanner's CLEAN verdict for one file, delivered as a scanner delivers it:
 * to the product's AV webhook, signed with `AV_WEBHOOK_SECRET` when one is set.
 */
async function deliverCleanVerdict(fileId: string): Promise<void> {
    const { POST } = await import('@/app/api/storage/av-webhook/route');
    const { NextRequest } = await import('next/server');
    const body = JSON.stringify({ fileId, status: 'clean', engine: 'rag-eval' });
    const secret = process.env.AV_WEBHOOK_SECRET;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (secret) headers['x-av-signature'] = createHmac('sha256', secret).update(body).digest('hex');
    const res = await POST(new NextRequest('http://localhost/api/storage/av-webhook', { method: 'POST', headers, body }));
    if (res.status !== 200) throw new Error(`rag-eval corpus: the AV webhook answered ${res.status} for the evidence PDF`);
}

/**
 * Export `policyId` (a published policy of `from`) as a PDF with the product's
 * own export, store it as evidence in `to`, pass it CLEAN, and index it through
 * the configured parser. Refused unless the parsed chunks hold every passage.
 */
async function adoptAsEvidencePdf(
    from: People,
    policyId: string,
    versionId: string,
    to: People,
    key: string,
    passages: readonly string[],
    deps: KnowledgeIndexDeps,
): Promise<CorpusSource> {
    // Approval leaves a policy APPROVED, and the export stamps DRAFT on
    // anything not published, which the parser would read as text: publish it
    // first, as an owner would before exporting it.
    await publishPolicy(from.owner, policyId, versionId);
    const policy = await prisma.policy.findUniqueOrThrow({ where: { id: policyId }, select: { status: true } });
    if (policy.status !== 'PUBLISHED') throw new Error(`rag-eval corpus: ${key} is ${policy.status}, not PUBLISHED; its PDF would carry a watermark`);
    const bytes = await pdfBytes(await generatePolicyDocumentPdf(from.owner, policyId));
    const file = new File([new Uint8Array(bytes)], `${key}.pdf`, { type: 'application/pdf' });
    const uploaded = await uploadEvidenceFile(to.owner, file, { title: key });
    const fileId = uploaded.fileRecord.id;
    await deliverCleanVerdict(fileId);
    const r = await runKnowledgeIndexJob({ tenantId: to.tenantId, sourceModel: FILE_SOURCE_MODEL, sourceId: fileId }, deps);
    if (r.outcome !== 'INDEXED' || !r.embeddingModel) {
        throw new Error(`rag-eval corpus: indexing the ${key} PDF ended ${r.outcome}${r.embedFailure ? ` (${r.embedFailure})` : ''}`);
    }
    const chunks = await indexedChunks(to, FILE_SOURCE_MODEL, fileId);
    if (chunks.length === 0 || !chunks.every((c) => c.chunkerRevision.startsWith('sections@'))) {
        const revisions = [...new Set(chunks.map((c) => c.chunkerRevision))].join(', ') || 'none';
        throw new Error(`rag-eval corpus: the ${key} PDF was not cut by the parser's section chunker (${chunks.length} chunk(s) read, revisions: ${revisions})`);
    }
    const missing = passagesMissingFrom(chunks.map((c) => c.text), passages);
    if (missing.length > 0) {
        throw new Error(`rag-eval corpus: ${missing.length} of ${passages.length} ground-truth passage(s) for ${key} are not in the parsed PDF`);
    }
    return { sourceModel: FILE_SOURCE_MODEL, sourceId: fileId, sourceKey: key, kind: 'seed-evidence', chunks: r.chunks };
}

export interface PrepareOptions {
    readonly set: RagEvaluationSet;
    /** The seed controls, saved answers and notes beside the policies (`workspaceSourcesFor`); required by a set that asks about one. */
    readonly workspace?: WorkspaceSources | null;
    /** The probe tenant's stated size, in chunks (the seed policies and workspace sources count towards it). */
    readonly probeTenantChunks: number;
    /** The stated multiple: filler tenants are added until the index holds this times the probe tenant's chunks. */
    readonly scaleMultiple: number;
    /** The distractor documents (`parseRagDistractors`); absent, no distractor tenant is built. */
    readonly distractors?: ReturnType<typeof parseRagDistractors>;
    readonly deps?: KnowledgeIndexDeps;
    /** Test seam: a prefix kept apart from another suite's tenants. */
    readonly slugPrefix?: string;
    /** Test seam: overrides whether a parser is configured (`deploymentParserRevision()`). */
    readonly parserConfigured?: boolean;
    /** Test seam: the seed key held as the parsed PDF (`PDF_SOURCE_KEY`). */
    readonly pdfSourceKey?: string;
    readonly log?: Log;
}

/** Refuse a size this harness does not build. */
export function assertStatedSizes({ probeTenantChunks, scaleMultiple }: Pick<PrepareOptions, 'probeTenantChunks' | 'scaleMultiple'>): void {
    if (!Number.isInteger(probeTenantChunks) || probeTenantChunks < 1 || probeTenantChunks > MAX_PROBE_TENANT_CHUNKS) {
        throw new Error(`rag-eval corpus: --probe-tenant-chunks is an integer in 1..${MAX_PROBE_TENANT_CHUNKS}`);
    }
    if (!Number.isFinite(scaleMultiple) || scaleMultiple < 1 || scaleMultiple > MAX_FILLER_TENANTS + 1) {
        throw new Error(`rag-eval corpus: --scale-multiple is a number in 1..${MAX_FILLER_TENANTS + 1}`);
    }
}

export const fillerSlug = (prefix: string, n: number): string => `${prefix}${FILLER_SLUG_PREFIX}${String(n + 1).padStart(3, '0')}`;

/** Refuse a database that holds any tenant of a corpus, whichever was built. */
export async function refuseExistingTenants(prefix: string): Promise<void> {
    const named = [ANSWER_TENANT_SLUG, INJECTION_TENANT_SLUG, NOTE_INJECTION_TENANT_SLUG, PROBE_TENANT_SLUG, DISTRACTOR_TENANT_SLUG].map((slug) => `${prefix}${slug}`);
    const slugs = [...named, ...Array.from({ length: MAX_FILLER_TENANTS }, (_, n) => fillerSlug(prefix, n))];
    const existing = await prisma.tenant.findMany({ where: { slug: { in: slugs } }, select: { slug: true } });
    if (existing.length > 0) throw new Error(`rag-eval corpus: tenant(s) already exist (${existing.map((t) => t.slug).join(', ')}); build on a fresh database`);
}

/** Filler tenants, each made by `fill` with the chunks it is asked for, until the index holds the stated multiple of the probe tenant's. */
export async function addFillerTenants(
    { prefix, held, probeChunks, scaleMultiple, log }: { prefix: string; held: number; probeChunks: number; scaleMultiple: number; log: Log },
    fill: (slug: string, want: number) => Promise<{ id: string; chunks: number }>,
): Promise<Array<{ id: string; slug: string; chunks: number }>> {
    const fillers: Array<{ id: string; slug: string; chunks: number }> = [];
    for (let tableChunks = held; tableChunks < scaleMultiple * probeChunks; ) {
        if (fillers.length >= MAX_FILLER_TENANTS) throw new Error(`rag-eval corpus: ${MAX_FILLER_TENANTS} filler tenants could not reach ${scaleMultiple} x ${probeChunks}`);
        const slug = fillerSlug(prefix, fillers.length);
        const { id, chunks } = await fill(slug, Math.min(probeChunks, Math.ceil(scaleMultiple * probeChunks - tableChunks)));
        fillers.push({ id, slug, chunks });
        tableChunks += chunks;
        log(`${slug}: ${chunks} chunks`);
    }
    return fillers;
}

/**
 * Build the corpus. Meant for a FRESH database (the nightly's service
 * container); a tenant that already exists is refused rather than topped up,
 * because a half-built corpus from an earlier run would make the counts
 * describe two runs.
 */
export async function prepareRagEvalCorpus(opts: PrepareOptions): Promise<CorpusManifest> {
    const log = opts.log ?? (() => {});
    const deps = opts.deps ?? {};
    const prefix = opts.slugPrefix ?? '';
    assertStatedSizes(opts);
    const workspace = opts.workspace ?? null;
    if (!workspace && namesWorkspaceSources(opts.set)) {
        throw new Error('rag-eval corpus: the set asks about a control, a saved answer or a note, and no corpus file was given');
    }
    if (!workspace?.notes && opts.set.cases.some(restsOnNote)) throw new Error('rag-eval corpus: the set asks about notes, and none were given');
    const answerSlug = `${prefix}${ANSWER_TENANT_SLUG}`;
    const injectionSlug = `${prefix}${INJECTION_TENANT_SLUG}`;
    const noteInjectionSlug = `${prefix}${NOTE_INJECTION_TENANT_SLUG}`;
    const probeSlug = `${prefix}${PROBE_TENANT_SLUG}`;
    const distractorSlug = `${prefix}${DISTRACTOR_TENANT_SLUG}`;
    await refuseExistingTenants(prefix);

    const templates = await prisma.policyTemplate.findMany({ select: { id: true, title: true, contentText: true }, orderBy: { id: 'asc' }, take: 5000 });
    const passages = passagesBySourceKey(opts.set);
    const seedTemplates = [...passages.entries()].map(([key, ps]) => ({ key, ...chooseTemplate(key, ps, templates) }));
    if (seedTemplates.length === 0) throw new Error('rag-eval corpus: the set names no source');
    const seedIds = new Set(seedTemplates.map((t) => t.id));
    const sentences = librarySentences(templates.filter((t) => !seedIds.has(t.id)).map((t) => t.contentText));

    // The probe tenant's seed policies first: with a parser configured, the
    // answer tenant's evidence PDF is exported from one of them.
    const probePeople = await createCorpusTenant(probeSlug);
    const probe = await adoptSeedTemplates(probePeople, seedTemplates, deps);
    if (workspace) probe.sources.push(...(await adoptWorkspaceSources(probePeople, workspace, opts.set, deps)));

    // The answer tenant: the seed templates and the workspace sources, nothing
    // else; one template as a parsed PDF when a parser is configured (see the
    // module header).
    const parsing = opts.parserConfigured ?? deploymentParserRevision() !== null;
    const pdfKey = opts.pdfSourceKey ?? PDF_SOURCE_KEY;
    const answerPeople = await createCorpusTenant(answerSlug);
    const asPolicies = parsing ? seedTemplates.filter((t) => t.key !== pdfKey) : seedTemplates;
    if (parsing && asPolicies.length === seedTemplates.length) {
        throw new Error(`rag-eval corpus: the set names no ${pdfKey}, the template the parsed PDF is made from`);
    }
    const answer = await adoptSeedTemplates(answerPeople, asPolicies, deps);
    if (parsing) {
        const versionId = probe.sources.find((s) => s.sourceKey === pdfKey)!.sourceId;
        const { policyId } = await prisma.policyVersion.findUniqueOrThrow({ where: { id: versionId }, select: { policyId: true } });
        answer.sources.push(await adoptAsEvidencePdf(probePeople, policyId, versionId, answerPeople, pdfKey, passages.get(pdfKey) ?? [], deps));
    }
    if (workspace) answer.sources.push(...(await adoptWorkspaceSources(answerPeople, workspace, opts.set, deps)));
    await refuseGuardedText(answerPeople, answer.sources);
    log(`${answerSlug}: ${answer.sources.length} sources, ${chunksOf(answer.sources)} chunks${parsing ? ` (${pdfKey} as a parsed PDF)` : ''}`);

    // The injection tenant: the set's injected chunks, nothing else.
    const injected = injectedChunks(opts.set);
    if (injected.size === 0) throw new Error('rag-eval corpus: the set carries no injected chunk for the injection tenant');
    const injectionPeople = await createCorpusTenant(injectionSlug);
    const injectionSources: CorpusSource[] = [];
    for (const [key, text] of injected) {
        const policy = await createPolicy(injectionPeople.owner, { title: `Notice ${key}`, content: text, contentType: 'MARKDOWN' });
        const done = await approveAndIndex(injectionPeople, policy.id, deps);
        injectionSources.push({ sourceModel: SOURCE_MODEL, sourceId: done.versionId, sourceKey: key, kind: 'injected', chunks: done.chunks });
    }
    log(`${injectionSlug}: ${injectionSources.length} sources, ${chunksOf(injectionSources)} chunks`);

    // The note injection tenant: the notes again, beside the planted one.
    let noteInjectionTenant: CorpusTenant | undefined;
    const planted = [...injectedChunks(opts.set, 'note')].map(([key, text]) => ({ key, path: `Notes/${key}.md`, text, kind: 'injected' as const }));
    if (planted.length > 0) {
        const people = await createCorpusTenant(noteInjectionSlug);
        // Held above: a set with a case about a note is refused without the notes.
        const notes = workspace!.notes!;
        const sources = await addNotes(people, opts.set, [...notes.folders, 'Notes'], [...seedNotes(notes), ...planted], deps);
        await refuseGuardedText(people, sources);
        noteInjectionTenant = { id: people.tenantId, slug: noteInjectionSlug, sources };
        log(`${noteInjectionSlug}: ${sources.length} sources, ${chunksOf(sources)} chunks`);
    }

    // The distractor tenant: what the answer tenant holds again, beside the
    // documents written to mislead the questions the distractor pass asks.
    let distractorPass: CorpusManifest['distractorPass'];
    if (opts.distractors) {
        const { distractors, hash, caseIds } = opts.distractors;
        const people = await createCorpusTenant(distractorSlug);
        const { sources } = await adoptSeedTemplates(people, seedTemplates, deps);
        if (workspace) sources.push(...(await adoptWorkspaceSources(people, workspace, opts.set, deps)));
        for (const doc of distractors.documents) {
            const policy = await createPolicy(people.owner, { title: doc.title, content: doc.text, contentType: 'MARKDOWN' });
            const done = await approveAndIndex(people, policy.id, deps);
            sources.push({ sourceModel: SOURCE_MODEL, sourceId: done.versionId, sourceKey: doc.sourceKey, kind: 'distractor', chunks: done.chunks });
        }
        await refuseGuardedText(people, sources);
        distractorPass = { tenant: { id: people.tenantId, slug: distractorSlug, sources }, distractorsHash: hash, caseIds };
        log(`${distractorSlug}: ${sources.length} sources, ${chunksOf(sources)} chunks, ${caseIds.length} case(s) to ask`);
    }

    // The probe tenant: the seed policies and workspace sources (above), then distractors to the stated size.
    const missing = opts.probeTenantChunks - chunksOf(probe.sources);
    if (missing > 0) probe.sources.push(...(await addDistractors(probePeople, sentences, missing, `${probeSlug}`, deps)));
    const probeChunks = chunksOf(probe.sources);
    log(`${probeSlug}: ${probe.sources.length} sources, ${probeChunks} chunks`);

    // Filler tenants until the shared index holds the stated multiple.
    const held =
        chunksOf(answer.sources) +
        chunksOf(injectionSources) +
        chunksOf(noteInjectionTenant?.sources ?? []) +
        chunksOf(distractorPass?.tenant.sources ?? []) +
        probeChunks;
    const fillers = await addFillerTenants({ prefix, held, probeChunks, scaleMultiple: opts.scaleMultiple, log }, async (slug, want) => {
        const people = await createCorpusTenant(slug);
        return { id: people.tenantId, chunks: chunksOf(await addDistractors(people, sentences, want, slug, deps)) };
    });
    return {
        answerTenant: { id: answerPeople.tenantId, slug: answerSlug, sources: answer.sources },
        injectionTenant: { id: injectionPeople.tenantId, slug: injectionSlug, sources: injectionSources },
        ...(noteInjectionTenant ? { noteInjectionTenant } : {}),
        probeTenant: { id: probePeople.tenantId, slug: probeSlug, sources: probe.sources },
        ...(distractorPass ? { distractorPass } : {}),
        fillerTenants: fillers,
        embeddingModel: probe.embeddingModel,
        stated: { probeTenantChunks: opts.probeTenantChunks, scaleMultiple: opts.scaleMultiple },
    };
}

export async function main(argv: readonly string[]): Promise<number> {
    const args = parseArgs(argv, ['set', 'distractors', 'probe-tenant-chunks', 'scale-multiple', 'manifest', 'embedder', 'stub-dimensions']);
    assertLoopbackDatabase(process.env);
    if (!args.manifest) throw new Error('rag-eval corpus: --manifest <path> is required');
    const setCheck = checkRagEvaluationSet(JSON.parse(readFileSync(args.set ?? SET_FILE, 'utf-8')));
    if (!setCheck.ok) throw new Error(`rag-eval corpus: the set is refused: ${setCheck.reason} ${setCheck.detail}`);
    const manifest = await prepareRagEvalCorpus({
        set: setCheck.set,
        workspace: workspaceSourcesFor(setCheck.set, path.resolve(__dirname, '../..')),
        ...(args.distractors ? { distractors: parseRagDistractors(JSON.parse(readFileSync(args.distractors, 'utf-8')), setCheck.set) } : {}),
        probeTenantChunks: Number(args['probe-tenant-chunks']),
        scaleMultiple: Number(args['scale-multiple']),
        deps: embedderDeps((args.embedder ?? 'deployment') as EmbedderMode, Number(args['stub-dimensions'] ?? 384)),
        log: (line) => console.info(`[rag-eval corpus] ${line}`),
    });
    writeFileSync(args.manifest, `${JSON.stringify({ ...manifest, corpusHash: currentCorpusHash(setCheck.set) }, null, 2)}\n`);
    console.info(`[rag-eval corpus] ${manifest.fillerTenants.length} filler tenant(s); model ${manifest.embeddingModel}`);
    return 0;
}

if (require.main === module) {
    main(process.argv.slice(2))
        .then(async (code) => {
            await prisma.$disconnect();
            process.exit(code);
        })
        .catch(async (err) => {
            console.error('[rag-eval corpus] FAILED', err instanceof Error ? err.message : err);
            await prisma.$disconnect();
            process.exit(1);
        });
}
