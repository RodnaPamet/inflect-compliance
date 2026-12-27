/**
 * The sources the knowledge index reads (vector store Phase 2.5,
 * `docs/ai-architecture/weaviate.md`), and how each yields its indexable text.
 *
 * A source reader is handed the index job's transaction (inside
 * `runInTenantContext`, so RLS applies and encrypted columns decrypt) and
 * answers one question about one row: what text, if any, belongs in the index
 * now. It never answers with a guess: a row that is gone, not yet approved or
 * holds no text is NOT indexable, and the job then removes whatever chunks the
 * row had, so the index follows the source down as well as up.
 *
 * The roadmap's four, in its order: `PolicyVersion.contentText` (approved
 * versions only), evidence file text (post-ClamAV, via the parser seam —
 * `FileRecord`, document parsing Phase 2.1), a control's own description
 * (`Control`), and the questionnaire answer library
 * (`QuestionnaireAnswerLibrary`). And the workspace's notes vault
 * (`KnowledgeNote`), which its own job walks (`jobs/notes-index.ts`). A source
 * is added here, with its reader, in the pull request that also enqueues the
 * job for it.
 *
 * Indexed is not searchable. `search_knowledge` searches a source only once a
 * committed evaluation record measured it (`measuredSources`,
 * `knowledge-search-mount.ts`), so a source added here is indexed at once and
 * stays out of every answer until then.
 *
 * @module app-layer/services/knowledge-sources
 */
import type { PrismaTx } from '@/lib/db-context';
import { deploymentParserRevision } from '@/lib/ai/parsing';
import { noteSearchText, noteTitle } from '@/lib/knowledge/notes-vault';
import { sanitizePlainText } from '@/lib/security/sanitize';
import type { RequestContext } from '../types';
import { agentCampaignFileIds } from './agent-campaign-evidence-access';

/** Every model the index reads, by its Prisma model name. */
export const KNOWLEDGE_SOURCE_MODELS = ['PolicyVersion', 'FileRecord', 'Control', 'QuestionnaireAnswerLibrary', 'KnowledgeNote'] as const;
export type KnowledgeSourceModel = (typeof KNOWLEDGE_SOURCE_MODELS)[number];

export function isKnowledgeSourceModel(value: string): value is KnowledgeSourceModel {
    return (KNOWLEDGE_SOURCE_MODELS as readonly string[]).includes(value);
}

/** Why a row yields no text. Each is a label, never a failure. */
export type NotIndexableReason =
    /** No such row in the tenant (deleted, or never there). */
    | 'GONE'
    /** The row's parent is soft-deleted. */
    | 'PARENT_DELETED'
    /** A policy version nobody has approved. */
    | 'NOT_APPROVED'
    /** The content lives elsewhere (an external link), so there is no text here. */
    | 'NO_INLINE_TEXT'
    /** A file, while no parsing service is configured (`DOC_PARSER_BASE_URL` unset). */
    | 'PARSER_NOT_CONFIGURED'
    /** A file that is not STORED (pending, failed, deleted) or is soft-deleted. */
    | 'NOT_STORED'
    /** A file the virus scan has not passed as CLEAN. Only CLEAN bytes are parsed. */
    | 'NOT_SCANNED_CLEAN'
    /** A file a newer version replaced (`previousFileRecordId` names it), or a saved answer a later one to the same question replaced. */
    | 'REPLACED'
    /** A file no live, unarchived evidence record holds. */
    | 'NO_LIVE_EVIDENCE'
    /** An agent recertification's evidence, which its own rule serves to few (`agent-campaign-evidence-access`). */
    | 'RESTRICTED_FILE'
    /** A control the workspace marked not applicable: its text describes nothing the workspace does. */
    | 'NOT_APPLICABLE'
    /** A module's record its declaration gives no text of (gone, deleted, too short to have a meaning of its own). */
    | 'NOTHING_OFFERED';

/** The stored file a `FileRecord` source names: what the index job reads and parses. */
export interface IndexableFile {
    readonly pathKey: string;
    readonly storageProvider: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
    /** The bytes the index parses must hash to this, or they are not this file. */
    readonly sha256: string;
    /** The scan verdict, asked again of the download gate before the bytes are read. */
    readonly scanStatus: string;
}

export type SourceText =
    | { readonly indexable: true; readonly text: string }
    | { readonly indexable: true; readonly file: IndexableFile }
    | { readonly indexable: false; readonly reason: NotIndexableReason };

export type SourceReader = (db: PrismaTx, ctx: RequestContext, sourceId: string) => Promise<SourceText>;

/**
 * HTML to the text a reader would see: block ends become paragraph breaks
 * (which is what the paragraph chunker splits on), every tag is dropped and
 * entities are decoded. The content was sanitised at its own write path
 * (`sanitizePolicyContent`); this only flattens it.
 */
export function htmlToIndexText(html: string): string {
    const blocked = html
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|section|article|blockquote|pre|h[1-6]|li|ul|ol|table|tr|thead|tbody)\s*>/gi, '\n\n');
    return sanitizePlainText(blocked);
}

/**
 * `PolicyVersion.contentText`, approved versions only. "Approved" is what
 * `decidePolicyApproval` records: a `PolicyApproval` for this exact version
 * with status `APPROVED`. A version published through the approval bypass has
 * no such row and is not indexed; nor is any version of a soft-deleted policy.
 */
async function readPolicyVersion(db: PrismaTx, ctx: RequestContext, sourceId: string): Promise<SourceText> {
    const version = await db.policyVersion.findFirst({
        where: { id: sourceId, tenantId: ctx.tenantId },
        select: {
            contentType: true,
            contentText: true,
            policy: { select: { deletedAt: true } },
            approvals: { where: { tenantId: ctx.tenantId, status: 'APPROVED' }, select: { id: true }, take: 1 },
        },
    });
    if (!version) return { indexable: false, reason: 'GONE' };
    if (version.policy.deletedAt) return { indexable: false, reason: 'PARENT_DELETED' };
    if (version.approvals.length === 0) return { indexable: false, reason: 'NOT_APPROVED' };
    if (version.contentType === 'EXTERNAL_LINK' || !version.contentText) {
        return { indexable: false, reason: 'NO_INLINE_TEXT' };
    }
    const text = version.contentType === 'HTML' ? htmlToIndexText(version.contentText) : version.contentText;
    return { indexable: true, text };
}

/**
 * A `FileRecord` (document parsing Phase 2.1): an evidence file, indexed from
 * its stored bytes through the parser seam. This reader decides only WHETHER
 * the file belongs in the index and names the bytes; the index job reads and
 * parses them outside its transaction and checks the hash again under the lock.
 *
 * Indexable only when every one of the download path's own gates would pass:
 * a parser is configured (otherwise nothing changes, G9), the row is STORED and
 * not soft-deleted, the scan said CLEAN (never PENDING, never the scanner-off
 * mode's synthetic verdict, which is not persisted), no newer version replaced
 * it, a live evidence record that is not archived holds it, and it is not an
 * agent recertification's evidence. A search answers everybody who may
 * download evidence, and that file is served to its reviewer and the register's
 * holders only.
 */
async function readFileRecord(db: PrismaTx, ctx: RequestContext, sourceId: string): Promise<SourceText> {
    const file = await db.fileRecord.findFirst({
        where: { id: sourceId, tenantId: ctx.tenantId },
        select: {
            pathKey: true,
            storageProvider: true,
            mimeType: true,
            sizeBytes: true,
            sha256: true,
            status: true,
            scanStatus: true,
            deletedAt: true,
        },
    });
    if (!file) return { indexable: false, reason: 'GONE' };
    if (deploymentParserRevision() === null) return { indexable: false, reason: 'PARSER_NOT_CONFIGURED' };
    if (file.status !== 'STORED' || file.deletedAt) return { indexable: false, reason: 'NOT_STORED' };
    if (file.scanStatus !== 'CLEAN') return { indexable: false, reason: 'NOT_SCANNED_CLEAN' };
    const newer = await db.fileRecord.findFirst({
        where: { tenantId: ctx.tenantId, previousFileRecordId: sourceId },
        select: { id: true },
    });
    if (newer) return { indexable: false, reason: 'REPLACED' };
    const holder = await db.evidence.findFirst({
        where: { tenantId: ctx.tenantId, fileRecordId: sourceId, deletedAt: null, isArchived: false },
        select: { id: true },
    });
    if (!holder) return { indexable: false, reason: 'NO_LIVE_EVIDENCE' };
    if ((await agentCampaignFileIds(db, ctx.tenantId, [sourceId])).size > 0) {
        return { indexable: false, reason: 'RESTRICTED_FILE' };
    }
    return {
        indexable: true,
        file: {
            pathKey: file.pathKey,
            storageProvider: file.storageProvider,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes,
            sha256: file.sha256,
            scanStatus: file.scanStatus,
        },
    };
}

/**
 * A control's text: its heading (code and name), then each description field
 * it holds, labelled, one paragraph each, which is what the paragraph chunker
 * splits on. The status is NOT part of the text: a status write would have to
 * re-index the control, and a passage saying "implemented" would go on saying
 * it until that ran. The citation carries the status as it is read.
 */
export function controlIndexText(control: {
    readonly code: string | null;
    readonly name: string;
    readonly objective: string | null;
    readonly successCriteria: string | null;
    readonly testingMethodology: string | null;
}): string {
    const labelled = (label: string, value: string | null): string | null => {
        const text = value ? htmlToIndexText(value).trim() : '';
        return text ? `${label}: ${text}` : null;
    };
    return [
        `Control ${controlTitle(control)}`,
        labelled('Objective', control.objective),
        labelled('Success criteria', control.successCriteria),
        labelled('Testing methodology', control.testingMethodology),
    ]
        .filter((part): part is string => part !== null)
        .join('\n\n');
}

function controlTitle(control: { readonly code: string | null; readonly name: string }): string {
    const name = sanitizePlainText(control.name).trim();
    const code = control.code?.trim();
    return code ? `${code} ${name}` : name;
}

/**
 * A `Control` the workspace owns. A catalogue row (`tenantId` NULL) belongs to
 * no workspace and is never read here. A soft-deleted control reads as gone,
 * and one marked not applicable is not indexed: a passage from either would
 * answer "what do we do about X" with something the workspace does not do.
 */
async function readControl(db: PrismaTx, ctx: RequestContext, sourceId: string): Promise<SourceText> {
    const control = await db.control.findFirst({
        where: { id: sourceId, tenantId: ctx.tenantId, deletedAt: null },
        select: {
            code: true,
            name: true,
            objective: true,
            successCriteria: true,
            testingMethodology: true,
            applicability: true,
        },
    });
    if (!control) return { indexable: false, reason: 'GONE' };
    if (control.applicability !== 'APPLICABLE') return { indexable: false, reason: 'NOT_APPLICABLE' };
    return { indexable: true, text: controlIndexText(control) };
}

/** Of the library's rows for these questions, the id of the newest one per question. */
async function newestAnswerIds(db: PrismaTx, ctx: RequestContext, questions: readonly string[]): Promise<Set<string>> {
    const rows = await db.questionnaireAnswerLibrary.findMany({
        where: { tenantId: ctx.tenantId, questionText: { in: [...new Set(questions)] } },
        select: { id: true },
        distinct: ['questionText'],
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: questions.length,
    });
    return new Set(rows.map((r) => r.id));
}

/**
 * A saved answer's text: the question, then the answer, with no labels. The word
 * "Answer", a colon and then "None", "True" or a single letter is what the content
 * guard reads as an order to the model (`inj.answer_steering.option_directive`), so
 * a labelled one would stop every assistant turn whose search returns it.
 */
export function libraryAnswerIndexText(question: string, answer: string): string {
    return `${question}\n\n${answer}`;
}

/**
 * A row of the questionnaire answer library: an answer a person accepted
 * (`acceptQuestionnaireItem`), with the question it answered, since the answer
 * alone often reads "Yes, annually". Accepting the same question again adds a
 * row rather than changing one, so only the NEWEST answer to a question is
 * indexed; an earlier one would be found beside it and read as current.
 */
async function readLibraryAnswer(db: PrismaTx, ctx: RequestContext, sourceId: string): Promise<SourceText> {
    const row = await db.questionnaireAnswerLibrary.findFirst({
        where: { id: sourceId, tenantId: ctx.tenantId },
        select: { questionText: true, answerText: true },
    });
    if (!row) return { indexable: false, reason: 'GONE' };
    if (!(await newestAnswerIds(db, ctx, [row.questionText])).has(sourceId)) return { indexable: false, reason: 'REPLACED' };
    const answer = sanitizePlainText(row.answerText).trim();
    if (!answer) return { indexable: false, reason: 'NO_INLINE_TEXT' };
    return { indexable: true, text: libraryAnswerIndexText(sanitizePlainText(row.questionText).trim(), answer) };
}

/**
 * A note of the workspace's vault: its folder and name as the first line, then
 * its text. Both were cleaned and screened before they were stored.
 */
async function readKnowledgeNote(db: PrismaTx, ctx: RequestContext, sourceId: string): Promise<SourceText> {
    const note = await db.knowledgeNote.findFirst({
        where: { id: sourceId, tenantId: ctx.tenantId },
        select: { vaultNotePath: true, vaultNoteText: true },
    });
    if (!note) return { indexable: false, reason: 'GONE' };
    return { indexable: true, text: noteSearchText(note.vaultNotePath, note.vaultNoteText) };
}

export const KNOWLEDGE_SOURCES: Readonly<Record<KnowledgeSourceModel, SourceReader>> = {
    PolicyVersion: readPolicyVersion,
    FileRecord: readFileRecord,
    Control: readControl,
    QuestionnaireAnswerLibrary: readLibraryAnswer,
    KnowledgeNote: readKnowledgeNote,
};

/**
 * What a search hit cites: the row a person would open to read the passage
 * in place (vector store Phase 3). Titles and ids only — the passage itself is
 * the chunk's text, hydrated separately from `KnowledgeChunk`.
 */
export interface KnowledgeCitation {
    /**
     * The citable parent: the policy a version belongs to, the evidence record
     * a file is held by, the control itself, the saved questionnaire answer,
     * the note.
     */
    readonly kind: 'policy' | 'evidence' | 'control' | 'questionnaire-answer' | 'note';
    readonly id: string;
    readonly title: string;
    /** The version of the parent the passage was cut from, when the source is versioned. */
    readonly version: number | null;
    /**
     * A control's status when the hit was read (`ControlStatus`), and present
     * for a control alone: its text says what the control requires, and only
     * the status says whether it is in place.
     */
    readonly status?: string;
}

/**
 * Resolve the citations of a page of source ids, in the reader's
 * transaction. A source that is gone, or whose parent is soft-deleted, has no
 * entry: the index job will remove its chunks, and until it has, a hit on them
 * must not be cited as current.
 */
export type CitationReader = (
    db: PrismaTx,
    ctx: RequestContext,
    sourceIds: readonly string[],
) => Promise<Map<string, KnowledgeCitation>>;

async function citePolicyVersions(
    db: PrismaTx,
    ctx: RequestContext,
    sourceIds: readonly string[],
): Promise<Map<string, KnowledgeCitation>> {
    if (sourceIds.length === 0) return new Map();
    const rows = await db.policyVersion.findMany({
        where: { tenantId: ctx.tenantId, id: { in: [...sourceIds] }, policy: { deletedAt: null } },
        select: { id: true, versionNumber: true, policy: { select: { id: true, title: true } } },
        take: sourceIds.length,
    });
    return new Map(
        rows.map((r) => [r.id, { kind: 'policy' as const, id: r.policy.id, title: r.policy.title, version: r.versionNumber }]),
    );
}

/**
 * A file is cited by the evidence record that holds it — the oldest live,
 * unarchived one when the upload's SHA-256 dedup shares it — at the record's
 * file version. A file that is no longer indexable by the reader's rules
 * (replaced, deleted, no live holder, restricted) has no citation, so a stale hit on it is
 * dropped rather than cited.
 */
async function citeFileRecords(
    db: PrismaTx,
    ctx: RequestContext,
    sourceIds: readonly string[],
): Promise<Map<string, KnowledgeCitation>> {
    if (sourceIds.length === 0) return new Map();
    const [files, newer, holders, restricted] = await Promise.all([
        db.fileRecord.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...sourceIds] }, status: 'STORED', deletedAt: null, scanStatus: 'CLEAN' },
            select: { id: true },
            take: sourceIds.length,
        }),
        db.fileRecord.findMany({
            where: { tenantId: ctx.tenantId, previousFileRecordId: { in: [...sourceIds] } },
            select: { previousFileRecordId: true },
            take: sourceIds.length,
        }),
        db.evidence.findMany({
            where: { tenantId: ctx.tenantId, fileRecordId: { in: [...sourceIds] }, deletedAt: null, isArchived: false },
            select: { id: true, title: true, fileRecordId: true, fileVersion: true },
            orderBy: { createdAt: 'asc' },
            // A shared file has a handful of holders; one is cited.
            take: sourceIds.length * 10,
        }),
        agentCampaignFileIds(db, ctx.tenantId, sourceIds),
    ]);
    const replaced = new Set(newer.map((n) => n.previousFileRecordId));
    const live = new Set(files.map((f) => f.id).filter((id) => !replaced.has(id) && !restricted.has(id)));
    const out = new Map<string, KnowledgeCitation>();
    for (const h of holders) {
        if (!h.fileRecordId || !live.has(h.fileRecordId) || out.has(h.fileRecordId)) continue;
        out.set(h.fileRecordId, { kind: 'evidence', id: h.id, title: h.title, version: h.fileVersion });
    }
    return out;
}

/** A control is cited by itself, while it is live and applicable (the reader's own rules). */
async function citeControls(
    db: PrismaTx,
    ctx: RequestContext,
    sourceIds: readonly string[],
): Promise<Map<string, KnowledgeCitation>> {
    if (sourceIds.length === 0) return new Map();
    const rows = await db.control.findMany({
        where: { tenantId: ctx.tenantId, id: { in: [...sourceIds] }, deletedAt: null, applicability: 'APPLICABLE' },
        select: { id: true, code: true, name: true, status: true },
        take: sourceIds.length,
    });
    return new Map(
        rows.map((r) => [r.id, { kind: 'control' as const, id: r.id, title: controlTitle(r), version: null, status: r.status }]),
    );
}

/** The longest question a saved answer is cited by; the passage holds the whole of it. */
const ANSWER_TITLE_MAX = 160;

/** A saved answer is cited by the question it answered, while it is the newest answer to it. */
async function citeLibraryAnswers(
    db: PrismaTx,
    ctx: RequestContext,
    sourceIds: readonly string[],
): Promise<Map<string, KnowledgeCitation>> {
    if (sourceIds.length === 0) return new Map();
    const rows = await db.questionnaireAnswerLibrary.findMany({
        where: { tenantId: ctx.tenantId, id: { in: [...sourceIds] } },
        select: { id: true, questionText: true },
        take: sourceIds.length,
    });
    const newest = rows.length > 0 ? await newestAnswerIds(db, ctx, rows.map((r) => r.questionText)) : new Set<string>();
    return new Map(
        rows.filter((r) => newest.has(r.id)).map((r) => {
            const question = sanitizePlainText(r.questionText).trim();
            const title = question.length > ANSWER_TITLE_MAX ? `${question.slice(0, ANSWER_TITLE_MAX - 1)}…` : question;
            return [r.id, { kind: 'questionnaire-answer' as const, id: r.id, title, version: null }];
        }),
    );
}

/**
 * A note is cited by its folder and name, while the index covers its text as it
 * is now. A note changed by a later import is not cited until it is indexed
 * again: the passage found is the older text.
 */
async function citeKnowledgeNotes(
    db: PrismaTx,
    ctx: RequestContext,
    sourceIds: readonly string[],
): Promise<Map<string, KnowledgeCitation>> {
    if (sourceIds.length === 0) return new Map();
    const rows = await db.knowledgeNote.findMany({
        where: { tenantId: ctx.tenantId, id: { in: [...sourceIds] }, indexedDigest: { not: null } },
        select: { id: true, vaultNotePath: true },
        take: sourceIds.length,
    });
    return new Map(rows.map((r) => [r.id, { kind: 'note' as const, id: r.id, title: noteTitle(r.vaultNotePath), version: null }]));
}

export const KNOWLEDGE_CITATIONS: Readonly<Record<KnowledgeSourceModel, CitationReader>> = {
    PolicyVersion: citePolicyVersions,
    FileRecord: citeFileRecords,
    Control: citeControls,
    QuestionnaireAnswerLibrary: citeLibraryAnswers,
    KnowledgeNote: citeKnowledgeNotes,
};
