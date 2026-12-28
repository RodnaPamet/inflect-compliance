/**
 * The shape of a module's owner export (Inflect Business P12.2a).
 *
 * When an organization's commercial right to a module lapses, ends or is
 * suspended, the workspace's owner can still take the module's records away,
 * without the module's own routes reopening: the Platform export
 * (`src/app-layer/usecases/module-owner-export.ts`) reads them page by page
 * through the module's declared exporter. The exporter is the module's own
 * code and the only reader of its tables here; the platform never names a
 * module table.
 *
 * An exporter is versioned (`contract`, `inflect-<module>-export/<n>`): a
 * consumer reads a page by its contract, and a change to a row's shape is a
 * new contract, never an edit of the old one.
 */
import type { PrismaTx } from '@/lib/db-context';

/** Whose export this is: records are read as THIS person may see them. */
export interface ModuleExportScope {
    readonly tenantId: string;
    readonly userId: string;
}

/** One page of one kind of record, read one past the page to know if more follow. */
export interface ModuleExportPage {
    readonly rows: readonly Record<string, unknown>[];
    /** The cursor of the next page, or `null` when this page is the last. */
    readonly nextCursor: string | null;
}

export interface ModuleExporter {
    /** The versioned contract every page of this exporter follows. */
    readonly contract: string;
    /** The kinds of record it exports, in the order a full export reads them. */
    readonly kinds: readonly string[];
    /**
     * Whether this deployment lets the module's records out at all, for a module
     * whose export waits for a switch of its own. Closed, the export answers as
     * for a module that is not released. Absent: open.
     */
    readonly isOpen?: () => Promise<boolean>;
    /**
     * One page of `kind` after `cursor`, ordered by a stable key, at most
     * `take` rows. Called inside a READ ONLY transaction whose context holds
     * the module, so the module's row policy admits the read; it must write
     * nothing.
     */
    readonly readPage: (
        db: PrismaTx,
        scope: ModuleExportScope,
        kind: string,
        cursor: string | null,
        take: number,
    ) => Promise<ModuleExportPage>;
}
