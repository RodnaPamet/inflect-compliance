/**
 * THE DOCLING BACKEND — an HTTP client for a Docling-class parsing-only
 * service the operator runs inside the deployment (D-L4-4, owner 2026-11-11).
 *
 * It speaks docling-serve's `POST /v1/convert/source` with the document as a
 * base64 `file` source and asks for the `json` format only, then reads
 * the answer's `DoclingDocument` into the seam's {@link ParsedDocument}. The
 * service is stateless by design — a document goes in, structure comes out,
 * nothing is kept — which is the property RAGFlow's dataset lifecycle had to
 * be made to have with a create → delete dance and a "holds nothing" test.
 *
 * ── EGRESS (G6, as amended 2026-11-12) ─────────────────────────────────────
 *
 * The service runs INSIDE the deployment, so it is held to the in-deployment
 * rule, not `safeFetch`: every byte leaves through `inDeploymentRequest`
 * (`src/lib/ai/in-deployment-service.ts`) — http or https; every address the
 * host resolves to inside the deployment (RFC 1918, loopback, IPv6 ULA) and
 * the connection pinned to them; no redirect followed; one deadline that
 * covers the body read; and a byte cap that ABORTS the transfer rather than
 * truncating it. The base URL is operator config (`DOC_PARSER_BASE_URL`, read
 * only by `index.ts`), never a tenant column. This file contains no fetch call
 * of its own and has no fetch seam to inject one through;
 * `tests/guards/ssrf-egress-coverage.test.ts` holds both.
 *
 * It used to go through `wirePost` and so `safeFetch`, which admits only
 * PUBLIC https addresses — so a Docling container on the Compose network was
 * `EGRESS_REFUSED` on every parse until the operator put TLS and a self-hosted
 * CIDR allowlist in front of it. A public address is now the refused one: a
 * parser outside the deployment is a sub-processor (G2), not a configuration.
 *
 * ── UNTRUSTED OUTPUT (G4) ───────────────────────────────────────────────────
 *
 * Nothing the service returns is logged: not a heading, not a cell, not an
 * error string from its `errors` member. Log lines carry the reason code, the
 * HTTP status and byte counts. The tenant's file name is never sent either —
 * the service is told `document.<ext>`, derived from the media type.
 */
import { z } from 'zod';

import { inDeploymentRequest, type InDeploymentFailure } from '@/lib/ai/in-deployment-service';
import { logger } from '@/lib/observability/logger';

import { baseMime } from './stub-provider';
import { stitchContinuedTables } from './table-stitch';
import {
    DEFAULT_PARSER_LIMITS,
    refuse,
    sectionsToText,
    type DocumentParser,
    type ParseInput,
    type ParseOptions,
    type ParseRefusalReason,
    type ParseResult,
    type ParsedSection,
    type ParsedTable,
    type ParserLimits,
} from './types';

/** The path, fixed in code. Only the origin (and an optional prefix) is config. */
export const DOCLING_CONVERT_PATH = '/v1/convert/source';

/**
 * The docling-serve release this client is written against, and the one the
 * production Compose file and the Parse fidelity workflow pin by digest
 * (`tests/unit/knowledge-file-source.test.ts` holds the three equal). It names
 * the parser in the chunker revision the `search_knowledge` mount gate keys on
 * (Phase 2.3): a new release is a new revision, which needs a new record.
 */
export const DOCLING_SERVE_VERSION = '1.38.2';

/**
 * How long one Docling request may take (2026-12-18). The seam's default,
 * 120 s, is a text parser's: on the production parser (one CPU) a 482 KB PDF
 * ran past it on all three attempts of its night, and nothing indexed it.
 * Ten minutes fits three attempts and their backoff inside the parser's
 * window. A slow document holds the one-at-a-time gate that long, so the
 * queue wait (`DOCLING_QUEUE_WAIT_MS`) must stay longer than it.
 */
export const DOCLING_REQUEST_TIMEOUT_MS = 10 * 60_000;

/**
 * The parser's own ceiling on one document, in seconds, sent as
 * `document_timeout` and held by the service as
 * `DOCLING_SERVE_MAX_DOCUMENT_TIMEOUT` (deploy/docker-compose.prod.yml). Under
 * the request deadline, so the parser stops a document before the client
 * gives up on it.
 */
export const DOCLING_DOCUMENT_TIMEOUT_S = 570;

/**
 * Media type → the extension Docling detects the format from. A type not here
 * is `UNSUPPORTED_MEDIA` before anything is sent. `text/plain` is absent on
 * purpose: Docling has no plain-text reader, and the stub reads it.
 */
export const DOCLING_MIME_EXTENSIONS: Readonly<Record<string, string>> = {
    'application/pdf': 'pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
    'text/html': 'html',
    'text/markdown': 'md',
    'text/csv': 'csv',
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/tiff': 'tiff',
};

/**
 * The request body. `to_formats: ['json']` only: the Markdown and HTML
 * renderings would multiply the bytes read for nothing this client uses.
 * `image_export_mode: 'placeholder'` keeps page images out of the answer.
 *
 * `sources` with `kind: 'file'` is docling-serve's v1 shape. The client used to
 * send `file_sources`, which the service no longer accepts: v1.38.2 answered
 * every request 422, measured by the parse-fidelity workflow on its first run
 * (2026-11-27). `target: { kind: 'inbody' }` is stated rather than left to the
 * service: an omitted target resolves to a presigned URL wherever the
 * deployment has artifact storage, and this client reads only an in-body answer.
 *
 * `document_timeout` is the parser's own ceiling on one document, a little
 * under the request deadline: a document too slow to convert ends INSIDE the
 * parser (a `partial_success`, refused as `PARTIAL_PARSE`) rather than
 * running on after this client has given up, which docling-serve cannot stop.
 */
export function buildConvertRequest(bytes: Uint8Array, ext: string): string {
    return JSON.stringify({
        options: {
            to_formats: ['json'],
            do_ocr: true,
            image_export_mode: 'placeholder',
            document_timeout: DOCLING_DOCUMENT_TIMEOUT_S,
        },
        sources: [
            { kind: 'file', base64_string: Buffer.from(bytes).toString('base64'), filename: `document.${ext}` },
        ],
        target: { kind: 'inbody' },
    });
}

// ── The answer, read strictly where it matters and loosely where it does not ──
//
// Only the members this client reads are declared. Unknown members are
// stripped (zod's default), so a newer service that adds fields still parses;
// a service that CHANGES one of these is a CONTRACT_VIOLATION, never a guess.

const ProvSchema = z.object({ page_no: z.number().int().positive() });

const TextItemSchema = z.object({
    label: z.string(),
    text: z.string(),
    prov: z.array(ProvSchema).optional(),
    level: z.number().int().nonnegative().optional(),
    content_layer: z.string().optional(),
});

const TableItemSchema = z.object({
    prov: z.array(ProvSchema).optional(),
    content_layer: z.string().optional(),
    data: z.object({
        grid: z.array(z.array(z.object({ text: z.string(), column_header: z.boolean().optional() }))),
    }),
});

const DoclingDocumentSchema = z.object({
    texts: z.array(TextItemSchema),
    tables: z.array(TableItemSchema).optional(),
    pages: z.record(z.string(), z.unknown()).optional(),
});

const ConvertResponseSchema = z.object({
    status: z.enum(['success', 'partial_success', 'skipped', 'failure']),
    document: z.object({
        json_content: DoclingDocumentSchema.nullable().optional(),
    }),
});

type DoclingDocument = z.infer<typeof DoclingDocumentSchema>;

/** Labels that are page furniture or decoration rather than the document's text. */
const FURNITURE_LABELS: ReadonlySet<string> = new Set(['page_header', 'page_footer', 'picture']);
const HEADING_LABELS: ReadonlySet<string> = new Set(['title', 'section_header']);

function firstPage(prov: readonly { page_no: number }[] | undefined): number | null {
    return prov && prov.length > 0 ? prov[0].page_no : null;
}

/**
 * Map a DoclingDocument to the seam's shape. Returns a refusal reason when the
 * document is over the limits or empty — never a trimmed document.
 */
export function mapDoclingDocument(
    doc: DoclingDocument,
    limits: ParserLimits,
): { ok: true; sections: ParsedSection[]; tables: ParsedTable[]; pages: number | null } | { ok: false; reason: ParseRefusalReason } {
    const sections: ParsedSection[] = [];
    let current: { heading: string | null; level: number; page: number | null; paragraphs: string[] } = {
        heading: null,
        level: 0,
        page: null,
        paragraphs: [],
    };
    const close = () => {
        if (current.heading !== null || current.paragraphs.length > 0) sections.push(current);
    };
    let maxPage = 0;

    for (const item of doc.texts) {
        if (item.content_layer === 'furniture' || FURNITURE_LABELS.has(item.label)) continue;
        const page = firstPage(item.prov);
        if (page !== null && page > maxPage) maxPage = page;
        const text = item.text.trim();
        if (!text) continue;
        if (HEADING_LABELS.has(item.label)) {
            close();
            current = {
                heading: text,
                level: item.label === 'title' ? 0 : (item.level ?? 1),
                page,
                paragraphs: [],
            };
            if (sections.length + 1 > limits.maxSections) return { ok: false, reason: 'RESPONSE_OVER_LIMITS' };
            continue;
        }
        if (current.page === null) current.page = page;
        current.paragraphs.push(text);
    }
    close();
    if (sections.length > limits.maxSections) return { ok: false, reason: 'RESPONSE_OVER_LIMITS' };

    const rawTables = (doc.tables ?? []).filter((t) => t.content_layer !== 'furniture');
    if (rawTables.length > limits.maxTables) return { ok: false, reason: 'RESPONSE_OVER_LIMITS' };
    const tables: ParsedTable[] = [];
    for (const t of rawTables) {
        const cells = t.data.grid.reduce((n, row) => n + row.length, 0);
        if (cells > limits.maxCellsPerTable) return { ok: false, reason: 'RESPONSE_OVER_LIMITS' };
        if (cells === 0) continue;
        const page = firstPage(t.prov);
        if (page !== null && page > maxPage) maxPage = page;
        tables.push({ page, headerRows: headerRowsOf(t.data.grid), rows: t.data.grid.map((row) => row.map((c) => c.text)) });
    }
    // A table continued across a page break is put back together here, before
    // any consumer sees it (Phase 2.5, D-L4-12): every caller of the seam, the
    // index and the fidelity scorer alike, reads the stitched table.
    const stitched = stitchContinuedTables(tables);

    // Zero is never complete: a document with no text and no table did not parse.
    const hasText = sections.some((s) => s.paragraphs.length > 0 || s.heading !== null);
    if (!hasText && stitched.length === 0) return { ok: false, reason: 'EMPTY_DOCUMENT' };

    const declaredPages = doc.pages ? Object.keys(doc.pages).length : 0;
    const pages = declaredPages > 0 ? declaredPages : maxPage > 0 ? maxPage : null;
    return { ok: true, sections, tables: stitched, pages };
}

/**
 * The leading rows Docling marked as column headers: a row counts when every
 * cell in it is marked. A service that does not send the flag at all leaves it
 * unknown (`undefined`), which the stitcher treats as "not said", never as 0.
 */
function headerRowsOf(grid: readonly (readonly { column_header?: boolean }[])[]): number | undefined {
    if (!grid.some((row) => row.some((c) => c.column_header !== undefined))) return undefined;
    let n = 0;
    for (const row of grid) {
        if (row.length > 0 && row.every((c) => c.column_header === true)) n += 1;
        else break;
    }
    return n;
}

export interface DoclingParserConfig {
    /** Operator config. `DOCLING_CONVERT_PATH` is appended to it. */
    readonly baseUrl: string;
    readonly apiKey?: string;
    readonly limits?: Partial<ParserLimits>;
}

function reasonForStatus(status: number): ParseRefusalReason {
    if (status === 401 || status === 403) return 'AUTH_FAILED';
    if (status === 429 || status >= 500) return 'UPSTREAM_UNAVAILABLE';
    return 'UPSTREAM_REFUSED';
}

/**
 * The dial's failure → the seam's refusal. A name that does not resolve is the
 * service not being there — a stopped container is NXDOMAIN on the Compose
 * network, a resolver hiccup is EAI_AGAIN — so it is an outage, not a refused
 * address. An address outside the deployment, or a redirect, is a
 * configuration fault that will recur on every parse: it does not fall back.
 */
const DIAL_REFUSAL: Record<Exclude<InDeploymentFailure, 'HTTP_STATUS'>, ParseRefusalReason> = {
    OUTSIDE_DEPLOYMENT: 'EGRESS_REFUSED',
    REDIRECT_REFUSED: 'EGRESS_REFUSED',
    UNRESOLVABLE: 'UNREACHABLE',
    NETWORK_ERROR: 'UNREACHABLE',
    TIMEOUT: 'TIMEOUT',
    ABORTED: 'TIMEOUT',
    RESPONSE_TOO_LARGE: 'RESPONSE_TOO_LARGE',
};

/**
 * ONE PARSE AT A TIME, per process (owner, 2026-12-12). Docling holds its
 * layout and table models in memory and a conversion adds to them; two at once
 * took the 3,072 MiB container past its limit on two nights running (two PDFs
 * of 20 KB and 650 KB, whose delayed index jobs both became due at 00:30), and
 * the kernel killed it, so every attempt that followed while it reloaded read
 * UNREACHABLE. The gate is a FIFO at module level, because the seam builds a
 * fresh client for every parse (`resolveDocumentParser`): a gate on the
 * instance would gate nothing. One worker container runs every index job, so
 * a process-wide gate is the deployment-wide one.
 *
 * A wait is bounded: by `DOCLING_QUEUE_WAIT_MS`, and by the caller's deadline
 * when it is sooner. A wait that runs out is a `TIMEOUT`, an outage the index
 * job retries later, and sends nothing. The request's own deadline starts when
 * its turn comes, so waiting never shortens a parse.
 */
export const DOCLING_QUEUE_WAIT_MS = 15 * 60_000;

let doclingQueueTail: Promise<void> = Promise.resolve();

/** Run `work` when every earlier parse in this process has finished, or report that the wait ran out. */
async function inTurn<T>(maxWaitMs: number, work: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false; waitedMs: number }> {
    const earlier = doclingQueueTail;
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
        release = resolve;
    });
    doclingQueueTail = earlier.then(() => mine);
    const startedWaiting = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const turn = await Promise.race([
        earlier.then(() => 'TURN' as const),
        new Promise<'EXPIRED'>((resolve) => {
            timer = setTimeout(() => resolve('EXPIRED'), Math.max(0, maxWaitMs));
            timer.unref?.();
        }),
    ]);
    if (timer) clearTimeout(timer);
    if (turn === 'EXPIRED') {
        // Keep the queue moving: our place is given up once the parse ahead ends.
        void earlier.then(release);
        return { ran: false, waitedMs: Date.now() - startedWaiting };
    }
    try {
        return { ran: true, value: await work() };
    } finally {
        release();
    }
}

export function createDoclingParser(config: DoclingParserConfig): DocumentParser {
    const limits: ParserLimits = { ...DEFAULT_PARSER_LIMITS, timeoutMs: DOCLING_REQUEST_TIMEOUT_MS, ...config.limits };
    const url = config.baseUrl.replace(/\/+$/, '') + DOCLING_CONVERT_PATH;

    const record = (reason: ParseRefusalReason, fields: Record<string, unknown> = {}): ParseResult => {
        // Reason, status and sizes only. Never anything the service said.
        logger.warn('document-parser: docling refused', {
            component: 'document-parser',
            backend: 'docling',
            reason,
            ...fields,
        });
        return refuse('docling', reason);
    };

    return {
        backend: 'docling',
        async parse(input: ParseInput, opts: ParseOptions = {}): Promise<ParseResult> {
            const ext = DOCLING_MIME_EXTENSIONS[baseMime(input.mime)];
            if (!ext) return refuse('docling', 'UNSUPPORTED_MEDIA');
            if (input.bytes.byteLength > limits.maxInputBytes) {
                return record('INPUT_TOO_LARGE', { inputBytes: input.bytes.byteLength });
            }

            const headers: Record<string, string> = {
                'content-type': 'application/json',
                accept: 'application/json',
            };
            if (config.apiKey) headers['x-api-key'] = config.apiKey;

            const maxWaitMs =
                opts.deadlineAt === undefined ? DOCLING_QUEUE_WAIT_MS : Math.min(DOCLING_QUEUE_WAIT_MS, opts.deadlineAt - Date.now());
            const turn = await inTurn(maxWaitMs, () => {
                // The caller's deadline can only shorten the per-request ceiling,
                // read when this parse's turn comes.
                const deadlineMs =
                    opts.deadlineAt === undefined
                        ? limits.timeoutMs
                        : Math.min(limits.timeoutMs, opts.deadlineAt - Date.now());
                return inDeploymentRequest(
                    'doc-parser',
                    url,
                    { method: 'POST', headers, body: buildConvertRequest(input.bytes, ext) },
                    { deadlineMs, maxResponseBytes: limits.maxResponseBytes },
                );
            });
            if (!turn.ran) return record('TIMEOUT', { queuedMs: turn.waitedMs });
            const res = turn.value;
            if (!res.ok) {
                if (res.reason === 'HTTP_STATUS') {
                    return record(reasonForStatus(res.status ?? 0), { status: res.status });
                }
                return record(DIAL_REFUSAL[res.reason], res.refusal ? { rule: res.refusal } : {});
            }
            const status = res.status;
            if (!(res.contentType ?? '').toLowerCase().includes('application/json')) {
                // A zip answer, an HTML error page from a proxy — not this contract.
                return record('CONTRACT_VIOLATION', { status });
            }
            const raw = res.text;

            let json: unknown;
            try {
                json = JSON.parse(raw);
            } catch {
                return record('CONTRACT_VIOLATION', { status, responseBytes: raw.length });
            }
            const parsed = ConvertResponseSchema.safeParse(json);
            if (!parsed.success) return record('CONTRACT_VIOLATION', { status });

            // Fail closed on anything short of a whole conversion: a partial parse
            // reported as complete is an account of a document with pages missing.
            if (parsed.data.status === 'partial_success') return record('PARTIAL_PARSE');
            if (parsed.data.status !== 'success') return record('PARSE_FAILED');
            const doc = parsed.data.document.json_content;
            if (!doc) return record('CONTRACT_VIOLATION', { status });

            const mapped = mapDoclingDocument(doc, limits);
            if (!mapped.ok) return record(mapped.reason);
            const text = sectionsToText(mapped.sections);
            if (text.length > limits.maxTextChars) return record('RESPONSE_OVER_LIMITS');

            return {
                ok: true,
                document: {
                    trust: 'UNTRUSTED',
                    backend: 'docling',
                    sections: mapped.sections,
                    tables: mapped.tables,
                    text,
                    pages: mapped.pages,
                },
            };
        },
    };
}
