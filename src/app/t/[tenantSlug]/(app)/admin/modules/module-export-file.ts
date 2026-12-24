/**
 * A workspace owner's export of a module's records, collected into one file
 * (Inflect Business P12.3c). The route answers one page of one kind at a time
 * (`GET …/admin/module-exports/:moduleId?kind=&cursor=`, P12.2a); this reads
 * every page in order and hands back the whole kind, or a refusal.
 *
 * A file is made only from EVERY page: a refusal, a page the browser could not
 * read, a cursor the export already gave, or more pages than
 * `MODULE_EXPORT_MAX_PAGES` stop the collection and make no file. A partial
 * file would read as the module's records when it is only some of them.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { CommercialPhase } from '@/lib/billing/module-plans';
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { ModuleExportPageResult } from '@/app-layer/usecases/module-owner-export';

/** The most pages one kind is collected from: 500 pages of 200 rows. */
export const MODULE_EXPORT_MAX_PAGES = 500;

/** What the downloaded file holds. */
export interface ModuleExportFile {
    readonly contract: string;
    readonly module: GrantedModuleId;
    readonly kind: string;
    /** When the first page was read. */
    readonly exportedAt: string;
    readonly rowCount: number;
    readonly rows: readonly Record<string, unknown>[];
}

export type ModuleExportCollection =
    | { readonly ok: true; readonly file: ModuleExportFile }
    /** The server refused a page: its body, for the refusal's sentence. */
    | { readonly ok: false; readonly kind: 'REFUSED'; readonly body: unknown }
    /** A page could not be read, or did not answer for this export. */
    | { readonly ok: false; readonly kind: 'FAILED' }
    | { readonly ok: false; readonly kind: 'TOO_LARGE' };

function isPage(value: unknown): value is ModuleExportPageResult {
    if (typeof value !== 'object' || value === null) return false;
    const page = value as Record<string, unknown>;
    return (
        typeof page.contract === 'string' &&
        typeof page.module === 'string' &&
        typeof page.kind === 'string' &&
        typeof page.exportedAt === 'string' &&
        Array.isArray(page.rows) &&
        (page.nextCursor === null || typeof page.nextCursor === 'string')
    );
}

/**
 * Read every page of one kind. `fetchPage` asks the route for the page after
 * `cursor` (`null` for the first); `onProgress` hears the rows read so far.
 */
export async function collectModuleExport(
    moduleId: GrantedModuleId,
    kind: string,
    fetchPage: (cursor: string | null) => Promise<Response>,
    onProgress?: (rowsSoFar: number) => void,
): Promise<ModuleExportCollection> {
    const rows: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    let first: ModuleExportPageResult | null = null;
    for (let pages = 0; pages < MODULE_EXPORT_MAX_PAGES; pages += 1) {
        let res: Response;
        try {
            res = await fetchPage(cursor);
        } catch {
            return { ok: false, kind: 'FAILED' };
        }
        if (!res.ok) {
            const body: unknown = res.status >= 500 ? null : await res.json().catch(() => null);
            return { ok: false, kind: 'REFUSED', body };
        }
        const page: unknown = await res.json().catch(() => null);
        if (!isPage(page) || page.module !== moduleId || page.kind !== kind) return { ok: false, kind: 'FAILED' };
        if (first && page.contract !== first.contract) return { ok: false, kind: 'FAILED' };
        first ??= page;
        rows.push(...page.rows);
        onProgress?.(rows.length);
        if (page.nextCursor === null) {
            return {
                ok: true,
                file: {
                    contract: first.contract,
                    module: moduleId,
                    kind,
                    exportedAt: first.exportedAt,
                    rowCount: rows.length,
                    rows,
                },
            };
        }
        if (seen.has(page.nextCursor)) return { ok: false, kind: 'FAILED' };
        seen.add(page.nextCursor);
        cursor = page.nextCursor;
    }
    return { ok: false, kind: 'TOO_LARGE' };
}

/** `crm-accounts-2026-12-19.json`: the module, the kind and the day it was read. */
export function moduleExportFileName(file: Pick<ModuleExportFile, 'module' | 'kind' | 'exportedAt'>): string {
    const day = /^\d{4}-\d{2}-\d{2}/.exec(file.exportedAt)?.[0] ?? 'export';
    const kind = file.kind.replace(/[^a-z0-9-]/gi, '') || 'records';
    return `${file.module.toLowerCase()}-${kind}-${day}.json`;
}

/** Save the file in the browser. */
export function downloadModuleExport(file: ModuleExportFile): void {
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = moduleExportFileName(file);
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

/** How each commercial phase reads beside an open export. */
export const EXPORT_PHASE_BADGE: Readonly<Record<CommercialPhase, StatusBadgeVariant>> = {
    NOT_GOVERNED: 'neutral',
    SELF_HOSTED_DEFAULT: 'success',
    NO_SUBSCRIPTION: 'neutral',
    TRIAL: 'info',
    TRIAL_GRACE: 'warning',
    ACTIVE: 'success',
    PAST_DUE_GRACE: 'warning',
    LAPSED: 'warning',
    SUSPENDED: 'error',
    ENDED_EXIT_WINDOW: 'warning',
    ENDED: 'neutral',
    UNKNOWN: 'error',
};

/**
 * The message key each kind a module exports is named by. A kind the server
 * gains before this list does is shown by its own name.
 */
export const EXPORT_KIND_LABEL_KEY: Readonly<Record<string, string>> = {
    accounts: 'accounts',
    people: 'people',
    'account-people': 'accountPeople',
    leads: 'leads',
    deals: 'deals',
    'quote-revisions': 'quoteRevisions',
    customers: 'customers',
    suppliers: 'suppliers',
    items: 'items',
    journals: 'journals',
    'journal-lines': 'journalLines',
    'sales-documents': 'salesDocuments',
    'supplier-bills': 'supplierBills',
    'open-items': 'openItems',
    'stock-movements': 'stockMovements',
};
