/**
 * The section chunker (document parsing Phase 2.1,
 * `docs/ai-architecture/ragflow.md`): a parsed document's sections and tables
 * into knowledge chunks, each knowing where in the document it came from.
 *
 * ── What `sections@1` does ──────────────────────────────────────────────
 *
 *   1. A section's heading and paragraphs are cut with `paragraph@1`'s rule
 *      (`chunkParagraphs`), one section at a time: a chunk NEVER crosses a
 *      section boundary, so every chunk has exactly one section path.
 *   2. The section path is the chain of headings above and including the
 *      section's own, by heading level (`Annex A > A.5 Organisational`),
 *      joined with ` > `. Text before the first heading has none.
 *   3. Every table is ONE chunk, `kind: 'table'`, rendered as a Markdown table
 *      (first row as the header; `|` and line breaks in a cell escaped). It is
 *      placed after the last section that starts on or before the table's page,
 *      and takes that section's path.
 *   4. A table whose Markdown would pass `MAX_TABLE_CHUNK_CHARS` is cut into
 *      row groups that each repeat the header row. That is the per-chunk bound:
 *      one table is one chunk unless it is larger than any chunk may be.
 *
 * A table chunk is longer than `MAX_CHUNK_CHARS` as a rule, and the embedding
 * model reads its first 512 tokens (`paragraph-chunker.ts`): the vector is of
 * the header and the first rows, which is what a question about the table
 * names. The whole table is in `KnowledgeChunk.text`, which is what a hit
 * returns.
 *
 * Pure and deterministic, like `paragraph@1`.
 *
 * @module lib/knowledge/section-chunker
 */
import { chunkContentHash, chunkParagraphs, PARAGRAPH_CHUNKER_REVISION, type TextChunk } from './paragraph-chunker';

/** The revision of THIS chunk policy. The stored revision also names the parser (see `fileChunkerRevision`). */
export const SECTION_CHUNKER_REVISION = 'sections@1';

/**
 * What a parsed file's chunks are stored under: this chunk policy AND the
 * parser that produced the sections, e.g. `sections@1+docling-serve@1.38.2+stitch@1`.
 * A new parser release re-cuts every file (the reconcile replaces a chunk whose
 * revision differs), because the same file can parse differently.
 */
export function fileChunkerRevision(parserRevision: string): string {
    return `${SECTION_CHUNKER_REVISION}+${parserRevision}`;
}

/**
 * The chunker term of the retriever revision (Phase 2.3): `paragraph@1` while no
 * parser is configured — exactly the term every record so far was keyed by —
 * and both chunkers once one is, since the index then holds policy text cut
 * by `paragraph@1` and files cut by `sections@1` under that parser.
 */
export function knowledgeIndexChunkerRevision(parserRevision: string | null): string {
    return parserRevision === null ? PARAGRAPH_CHUNKER_REVISION : `${PARAGRAPH_CHUNKER_REVISION};${fileChunkerRevision(parserRevision)}`;
}

/** The longest table chunk, in characters of its Markdown. */
export const MAX_TABLE_CHUNK_CHARS = 16_000;

/** What a chunk says about where it came from: `page`, `sectionPath`, `kind`. */
export type ChunkKind = 'text' | 'table';

export interface LocatedChunk extends TextChunk {
    readonly kind: ChunkKind;
    readonly page: number | null;
    readonly sectionPath: string | null;
}

/** The parts of a parsed document the chunker reads (a `ParsedDocument` has them). */
export interface ChunkableDocument {
    readonly sections: readonly {
        readonly heading: string | null;
        readonly level: number;
        readonly page: number | null;
        readonly paragraphs: readonly string[];
    }[];
    readonly tables: readonly { readonly page: number | null; readonly rows: readonly (readonly string[])[] }[];
}

const SECTION_PATH_SEP = ' > ';

function escapeCell(cell: string): string {
    return cell.replace(/\r\n?|\n/g, ' ').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').trim();
}

function markdownRow(row: readonly string[], width: number): string {
    const cells = Array.from({ length: width }, (_, i) => escapeCell(row[i] ?? ''));
    return `| ${cells.join(' | ')} |`;
}

/**
 * A table as Markdown, cut into pieces of at most `max` characters that each
 * repeat the header. One piece for any table that fits. A table with no rows
 * renders as nothing.
 */
export function tableToMarkdown(rows: readonly (readonly string[])[], max: number = MAX_TABLE_CHUNK_CHARS): string[] {
    if (rows.length === 0) return [];
    const width = Math.max(...rows.map((r) => r.length));
    if (width === 0) return [];
    const head = [markdownRow(rows[0], width), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`].join('\n');
    const body = rows.slice(1).map((r) => markdownRow(r, width));
    if (body.length === 0) return [head];
    const pieces: string[] = [];
    let current = head;
    let count = 0;
    for (const line of body) {
        if (count > 0 && current.length + 1 + line.length > max) {
            pieces.push(current);
            current = head;
            count = 0;
        }
        current += `\n${line}`;
        count += 1;
    }
    pieces.push(current);
    return pieces;
}

const HAS_WORD = /[\p{L}\p{N}]/u;

/** Cut a parsed document into `sections@1` chunks. */
export function chunkSections(doc: ChunkableDocument): LocatedChunk[] {
    type Draft = { readonly text: string; readonly kind: ChunkKind; readonly page: number | null; readonly sectionPath: string | null };

    // Each section's path and chunks, in document order.
    const stack: { level: number; heading: string }[] = [];
    const sectionDrafts: { page: number | null; path: string | null; drafts: Draft[] }[] = [];
    for (const s of doc.sections) {
        if (s.heading !== null) {
            while (stack.length > 0 && stack[stack.length - 1].level >= s.level) stack.pop();
            stack.push({ level: s.level, heading: s.heading.replace(/\s+/g, ' ').trim() });
        }
        const path = stack.length > 0 ? stack.map((h) => h.heading).join(SECTION_PATH_SEP) : null;
        const body = [...(s.heading !== null ? [s.heading] : []), ...s.paragraphs].join('\n\n');
        const drafts = chunkParagraphs(body).map((c) => ({ text: c.text, kind: 'text' as const, page: s.page, sectionPath: path }));
        sectionDrafts.push({ page: s.page, path, drafts });
    }

    // Each table after the last section that starts on or before its page.
    const tablesAfter = new Map<number, Draft[]>();
    const leading: Draft[] = [];
    for (const t of doc.tables) {
        let at = -1;
        if (t.page !== null) {
            for (let i = 0; i < sectionDrafts.length; i++) {
                const p = sectionDrafts[i].page;
                if (p !== null && p <= t.page) at = i;
            }
        } else {
            at = sectionDrafts.length - 1;
        }
        const path = at >= 0 ? sectionDrafts[at].path : null;
        const drafts = tableToMarkdown(t.rows)
            .filter((md) => HAS_WORD.test(md))
            .map((md) => ({ text: md, kind: 'table' as const, page: t.page, sectionPath: path }));
        if (at < 0) leading.push(...drafts);
        else tablesAfter.set(at, [...(tablesAfter.get(at) ?? []), ...drafts]);
    }

    const ordered: Draft[] = [...leading];
    sectionDrafts.forEach((s, i) => {
        ordered.push(...s.drafts, ...(tablesAfter.get(i) ?? []));
    });
    return ordered.map((d, chunkIndex) => ({ ...d, chunkIndex, contentHash: chunkContentHash(d.text) }));
}
