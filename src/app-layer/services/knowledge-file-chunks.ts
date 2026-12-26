/**
 * A stored evidence file into knowledge chunks (document parsing Phase 2.1,
 * `docs/ai-architecture/ragflow.md`). Called by the `knowledge-index` job for
 * a `FileRecord` source, OUTSIDE its transaction: a parse can take minutes,
 * and no row lock or connection is held across it. The job then re-reads the
 * row under the source's lock and stores these chunks only if the file still
 * hashes to what was parsed.
 *
 *   storage (the row's own provider) → at most the parser's input cap, read
 *     whole, its SHA-256 checked against the row (ClamAV passed THESE bytes)
 *   → parseDocument (the seam: the operator's backend, the stub on an outage)
 *   → guardParsedDocument (G4: parser output reaches a model only through it)
 *   → sections@1 chunks: sections bound them, each table one Markdown chunk
 *
 * ── A parse that fails is never a silently unindexed file ──────────────
 *
 * Every path ends in a {@link FileParseLabel}, which the job records on its
 * result, in its log line and on `knowledge_index.parse`:
 *
 *   PARSED          the backend's document, cut by `sections@1`
 *   PLAIN           a text file (the stub's format, routed there by the seam),
 *                   cut by the plain `paragraph@1` chunker
 *   FALLBACK_PLAIN  the parser refused or was down, and the file is text, so
 *                   the plain chunker cut its decoded text instead
 *   REFUSED         the parser refused a file that is not text, so there is no
 *                   plain text to fall back to: the run FAILS (`PARSE_FAILED`),
 *                   retried when the refusal was an outage, and any chunks the
 *                   file already has are kept — they are of these same bytes
 *   WITHHELD        the guard held the parsed text for review: the run fails
 *                   (`PARSE_WITHHELD`) and the file's chunks are removed
 *   UNREADABLE      the stored bytes could not be read, are over the cap, or
 *                   do not hash to the row: the run fails (`SOURCE_UNREADABLE`)
 *
 * Nothing here logs a byte of the document or of the parser's answer.
 *
 * @module app-layer/services/knowledge-file-chunks
 */
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';

import { guardParsedDocument } from '@/app-layer/ai/parsing/guard-parsed-document';
import type { RequestContext } from '@/app-layer/types';
import {
    createStubParser,
    DEFAULT_PARSER_LIMITS,
    OUTAGE_REASONS,
    parseDocument,
    type ParsedDocument,
    type ParseRefusalReason,
    type ParserBackend,
    type ParseResult,
} from '@/lib/ai/parsing';
import { chunkParagraphs, PARAGRAPH_CHUNKER_REVISION } from '@/lib/knowledge/paragraph-chunker';
import { chunkSections, fileChunkerRevision, type LocatedChunk } from '@/lib/knowledge/section-chunker';
import { isDownloadAllowed } from '@/lib/storage/av-scan';
import { getProviderByName } from '@/lib/storage/index';
import type { StorageProviderType } from '@/lib/storage/types';
import type { IndexableFile } from './knowledge-sources';

export type FileParseResultLabel = 'PARSED' | 'PLAIN' | 'FALLBACK_PLAIN' | 'REFUSED' | 'WITHHELD' | 'UNREADABLE';

/** How a file's parse went: always present on a `FileRecord` run's result. */
export interface FileParseLabel {
    readonly result: FileParseResultLabel;
    /** The backend whose answer was used, or which refused. */
    readonly backend: ParserBackend | 'none';
    /** The primary backend's refusal, when there was one (also on a fallback). */
    readonly reason?: ParseRefusalReason | 'READ_FAILED' | 'TOO_LARGE' | 'HASH_MISMATCH' | 'SCAN_GATE';
    /** For WITHHELD: the guard's rule ids, never the text they matched. */
    readonly guardRules?: readonly string[];
}

export type FileChunks =
    | {
          readonly ok: true;
          readonly chunks: readonly LocatedChunk[];
          /** The `chunkerRevision` these chunks are stored under. */
          readonly revision: string;
          readonly parse: FileParseLabel;
      }
    | {
          readonly ok: false;
          readonly outcome: 'PARSE_FAILED' | 'PARSE_WITHHELD' | 'SOURCE_UNREADABLE';
          readonly parse: FileParseLabel;
          /** Whether a later attempt could succeed (the parser was down). */
          readonly transient: boolean;
          /** Whether the file's existing chunks must go (its text is suspect). */
          readonly removeChunks: boolean;
      };

/** Seams, for tests: the parse and the byte read. */
export interface FileChunkDeps {
    readonly parse?: (input: { bytes: Uint8Array; mime: string }) => Promise<ParseResult>;
    readonly readBytes?: (file: IndexableFile, max: number) => Promise<Uint8Array | 'TOO_LARGE'>;
}

/** Media types whose bytes are text the plain chunker can read when the parser cannot. */
function isTextMime(mime: string): boolean {
    const base = mime.split(';')[0].trim().toLowerCase();
    return base.startsWith('text/');
}

/** Read the object whole, refusing past `max` bytes rather than truncating. */
async function readStoredBytes(file: IndexableFile, max: number): Promise<Uint8Array | 'TOO_LARGE'> {
    if (file.sizeBytes > max) return 'TOO_LARGE';
    const provider = getProviderByName((file.storageProvider || 'local') as StorageProviderType);
    const stream: Readable = provider.readStream(file.pathKey);
    const parts: Buffer[] = [];
    let total = 0;
    for await (const chunk of stream) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        total += buf.length;
        if (total > max) {
            stream.destroy();
            return 'TOO_LARGE';
        }
        parts.push(buf);
    }
    return new Uint8Array(Buffer.concat(parts));
}

const failed = (
    outcome: 'PARSE_FAILED' | 'PARSE_WITHHELD' | 'SOURCE_UNREADABLE',
    parse: FileParseLabel,
    opts: { transient?: boolean; removeChunks?: boolean } = {},
): FileChunks => ({ ok: false, outcome, parse, transient: opts.transient ?? false, removeChunks: opts.removeChunks ?? false });

/** Guard a parsed document; null when the guard withheld it (with its rule ids). */
async function admit(ctx: RequestContext, document: ParsedDocument): Promise<{ doc: ParsedDocument } | { rules: string[] }> {
    const admission = await guardParsedDocument(ctx, document);
    if (!admission.admitted) return { rules: [...admission.outcome.ruleIds] };
    return { doc: admission.guarded.document };
}

/** The plain chunker over a text file's own bytes, through the stub so the text is guarded like any parse. */
async function plainFallback(ctx: RequestContext, bytes: Uint8Array, primary: FileParseLabel): Promise<FileChunks | null> {
    const stub = await createStubParser().parse({ bytes, mime: 'text/plain' });
    if (!stub.ok) return null;
    const admitted = await admit(ctx, stub.document);
    if ('rules' in admitted) {
        return failed('PARSE_WITHHELD', { result: 'WITHHELD', backend: 'stub', guardRules: admitted.rules }, { removeChunks: true });
    }
    return {
        ok: true,
        chunks: chunkParagraphs(admitted.doc.text).map((c) => ({ ...c, kind: 'text' as const, page: null, sectionPath: null })),
        revision: PARAGRAPH_CHUNKER_REVISION,
        parse: primary,
    };
}

/**
 * The chunks one stored file cuts into now, under `parserRevision` (the
 * deployment's, `deploymentParserRevision()`). Never throws for a reason it
 * can name; an unexpected fault propagates to the job.
 */
export async function chunkStoredFile(
    ctx: RequestContext,
    file: IndexableFile,
    parserRevision: string,
    deps: FileChunkDeps = {},
): Promise<FileChunks> {
    // ── The bytes the scanner passed, and only those ───────────────────────
    // The text cut from these bytes is served to whoever a search admits, so
    // the read asks the download gate as every serving read does
    // (tests/guards/evidence-download-authz.test.ts), on top of the reader's
    // own stricter CLEAN-only rule.
    if (!isDownloadAllowed(file.scanStatus)) {
        return failed('SOURCE_UNREADABLE', { result: 'UNREADABLE', backend: 'none', reason: 'SCAN_GATE' }, { removeChunks: true });
    }
    let bytes: Uint8Array | 'TOO_LARGE';
    try {
        bytes = await (deps.readBytes ?? readStoredBytes)(file, DEFAULT_PARSER_LIMITS.maxInputBytes);
    } catch {
        return failed('SOURCE_UNREADABLE', { result: 'UNREADABLE', backend: 'none', reason: 'READ_FAILED' }, { transient: true });
    }
    if (bytes === 'TOO_LARGE') {
        return failed('SOURCE_UNREADABLE', { result: 'UNREADABLE', backend: 'none', reason: 'TOO_LARGE' }, { removeChunks: true });
    }
    if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
        return failed('SOURCE_UNREADABLE', { result: 'UNREADABLE', backend: 'none', reason: 'HASH_MISMATCH' }, { removeChunks: true });
    }

    // ── The parse ──────────────────────────────────────────────────────────
    const result = await (deps.parse ?? ((input) => parseDocument(input)))({ bytes, mime: file.mimeType });

    if (result.ok) {
        const fromStub = result.document.backend === 'stub';
        // The stub answering for a text file the backend does not read is the
        // seam's normal route; the stub answering because the backend was down
        // is a fallback, and labelled one.
        const label: FileParseLabel = !fromStub
            ? { result: 'PARSED', backend: result.document.backend }
            : result.fallbackFrom && result.fallbackFrom.reason !== 'UNSUPPORTED_MEDIA'
              ? { result: 'FALLBACK_PLAIN', backend: 'stub', reason: result.fallbackFrom.reason }
              : { result: 'PLAIN', backend: 'stub' };
        const admitted = await admit(ctx, result.document);
        if ('rules' in admitted) {
            return failed('PARSE_WITHHELD', { result: 'WITHHELD', backend: result.document.backend, guardRules: admitted.rules }, { removeChunks: true });
        }
        if (fromStub) {
            return {
                ok: true,
                chunks: chunkParagraphs(admitted.doc.text).map((c) => ({ ...c, kind: 'text' as const, page: null, sectionPath: null })),
                revision: PARAGRAPH_CHUNKER_REVISION,
                parse: label,
            };
        }
        return { ok: true, chunks: chunkSections(admitted.doc), revision: fileChunkerRevision(parserRevision), parse: label };
    }

    // ── A refusal: the plain chunker where the file is text, a named failure where it is not ──
    const reason = result.fallbackFrom?.reason ?? result.reason;
    const backend = result.fallbackFrom?.backend ?? result.backend;
    if (isTextMime(file.mimeType)) {
        const plain = await plainFallback(ctx, bytes, { result: 'FALLBACK_PLAIN', backend: 'stub', reason });
        if (plain) return plain;
    }
    return failed('PARSE_FAILED', { result: 'REFUSED', backend, reason }, { transient: OUTAGE_REASONS.has(reason as ParseRefusalReason) });
}
