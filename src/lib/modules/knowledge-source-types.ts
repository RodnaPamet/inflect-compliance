/**
 * A module's texts in the Platform's knowledge store (Islestone module 6.5b1).
 *
 * The store (`KnowledgeChunk` and its embeddings), the chunker, the embedding
 * service and the index run are the Platform's: a module touches none of them.
 * It declares its texts here, one source per kind of record and permission, and
 * the Platform asks the declaration: what does this record say now, and may this
 * caller see it. The Platform learns no model of the module's and no rule of
 * who sees what.
 *
 * Pure: types only.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

import type { ModuleDeploymentSwitch } from './manifest-types';

/** What a record says now, for the index. */
export interface ModuleSourceText {
    /** Plain text, its paragraphs separated by blank lines: that is where the chunker cuts. */
    readonly text: string;
    /**
     * The module's own grouping of its records, by which a search is narrowed
     * before it runs (PM: the project). An id the Platform only compares; null
     * for a record in no group.
     */
    readonly moduleScopeId: string | null;
}

/** A passage's source as one caller may see it now. */
export interface ModuleSourceCitation {
    /**
     * The record a person opens to read the passage in place: for a comment, the
     * record it is on. Two sources of one record cite the same one, so an answer
     * can show it once.
     */
    readonly record: { readonly source: string; readonly id: string };
    readonly title: string;
    /** A short name beside the title (PM: a work item's key), where the record has one. */
    readonly label: string | null;
    readonly href: string;
}

/** One kind of text a module offers to the index. */
export interface ModuleKnowledgeSource {
    /**
     * Its name in the store (`KnowledgeChunk.sourceModel`). Unique among every
     * source of every module and of GRC's; never changed, since it is what the
     * stored rows are found by.
     */
    readonly name: string;
    /** Whether the caller may read this kind at all. Asked before a search, so a caller who may not costs none. */
    mayRead(ctx: RequestContext): boolean;
    /**
     * The texts of these records, for the INDEX: whatever their visibility, in
     * the module's own rows. A record that is gone, deleted or has nothing
     * worth indexing has no entry, and its passages are removed. Never show a
     * person what this returned: {@link cite} decides who sees a record.
     *
     * `hold`: keep every returned scope as it was read until the transaction
     * ends, by locking the record that carries it. The index run asks for it,
     * or a record moved to another group between this read and the run's commit
     * would leave its passages in the old one.
     */
    read(db: PrismaTx, ctx: RequestContext, ids: readonly string[], options?: { hold?: boolean }): Promise<ReadonlyMap<string, ModuleSourceText>>;
    /**
     * The citations of those of these records the caller may see NOW, by the
     * module's own rules read from its live rows. This decides what a search
     * shows: a passage whose source has no entry is dropped, whatever the store
     * says of it.
     */
    cite(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<ReadonlyMap<string, ModuleSourceCitation>>;
}

/** What one module declares. */
export interface ModuleKnowledge {
    /** The deployment's switch: while it is not `1`, nothing of the module is indexed. */
    readonly openWith: ModuleDeploymentSwitch;
    readonly sources: readonly ModuleKnowledgeSource[];
}
