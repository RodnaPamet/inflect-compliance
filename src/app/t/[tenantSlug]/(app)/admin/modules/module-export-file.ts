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
 *
 * A large kind asks for more pages than the read limit lets one person ask for in a
 * minute, so an answer of 429 is waited out and the same page is asked for again
 * (Islestone module 8.3a). A module with many kinds is also collected whole, into one
 * file with a record a line that names its kind (`collectWholeModuleExport`).
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { CommercialPhase } from '@/lib/billing/module-plans';
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { ModuleExportPageResult, ModuleExportStatus } from '@/app-layer/usecases/module-owner-export';
import { saveBlob } from '@/lib/save-blob';

/** The most pages one kind is collected from: 500 pages of 200 rows. */
export const MODULE_EXPORT_MAX_PAGES = 500;

/** How often in a row one page is asked for again after a 429, and the longest wait between. */
const MAX_WAITS = 5;
const LONGEST_WAIT_S = 90;

const pause = (seconds: number) => new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));

/** The page, once the read limit lets it through. */
async function pageWithinLimit(fetchPage: () => Promise<Response>, wait: (seconds: number) => Promise<void>): Promise<Response> {
    for (let waits = 0; ; waits += 1) {
        const res = await fetchPage();
        if (res.status !== 429 || waits === MAX_WAITS) return res;
        const asked = Number(res.headers.get('Retry-After'));
        await wait(Number.isFinite(asked) && asked > 0 ? Math.min(asked, LONGEST_WAIT_S) : 10);
    }
}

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
    wait: (seconds: number) => Promise<void> = pause,
): Promise<ModuleExportCollection> {
    const rows: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    let first: ModuleExportPageResult | null = null;
    for (let pages = 0; pages < MODULE_EXPORT_MAX_PAGES; pages += 1) {
        const after = cursor;
        let res: Response;
        try {
            res = await pageWithinLimit(() => fetchPage(after), wait);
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

/** A file the export names, as the owner is shown it beside its download (Islestone module 8.1b). */
export interface NamedExportFile {
    readonly id: string;
    readonly fileName: string;
    readonly byteCount: number | null;
    /** `READY` is handed out; the others are refused by the server, so no download is offered. */
    readonly state: 'READY' | 'CHECKING' | 'HELD';
}

export type NamedExportFilesPage = { readonly ok: true; readonly files: NamedExportFile[]; readonly nextCursor: string | null } | { readonly ok: false; readonly body: unknown };

/** One page of the kind whose rows are the files; a row of another shape is left out. */
export async function readExportFilesPage(fetchPage: () => Promise<Response>, wait: (seconds: number) => Promise<void> = pause): Promise<NamedExportFilesPage> {
    const res = await pageWithinLimit(fetchPage, wait).catch(() => null);
    const page: unknown = await res?.json().catch(() => null);
    if (!res?.ok || !isPage(page)) return { ok: false, body: res && res.status < 500 ? page : null };
    const files = page.rows.flatMap((row): NamedExportFile[] => {
        const stored = row.storedFile as Record<string, unknown> | null | undefined;
        if (typeof row.id !== 'string' || typeof stored?.fileName !== 'string') return [];
        const bytes = Number(stored.byteCount);
        const served = stored.check === 'CLEAN' || (typeof stored.allowedAt === 'string' && stored.check !== 'PENDING');
        return [{ id: row.id, fileName: stored.fileName, byteCount: Number.isFinite(bytes) ? bytes : null, state: served ? 'READY' : stored.check === 'PENDING' ? 'CHECKING' : 'HELD' }];
    });
    return { ok: true, files, nextCursor: page.nextCursor };
}

/** Every kind of a module, as the lines of one file. */
export interface WholeModuleExport {
    readonly module: GrantedModuleId;
    readonly exportedAt: string;
    readonly rowCount: number;
    /** The first line says what the file is; every other holds one record and names its kind. */
    readonly lines: readonly string[];
}

export type WholeModuleExportCollection = { readonly ok: true; readonly file: WholeModuleExport } | Extract<ModuleExportCollection, { ok: false }>;

/**
 * Read every page of every kind, in order; a refusal at any page makes no file. A kind the
 * owner lacks the access for is left out, and the file's first line names it (`withheld`).
 */
export async function collectWholeModuleExport(
    status: Pick<Extract<ModuleExportStatus, { open: true }>, 'module' | 'kinds' | 'withheld'>,
    fetchPageOf: (kind: string, cursor: string | null) => Promise<Response>,
    onProgress?: (kind: string, rowsSoFar: number) => void,
    wait: (seconds: number) => Promise<void> = pause,
): Promise<WholeModuleExportCollection> {
    const moduleId = status.module;
    const withheld = status.withheld.map((w) => w.kind);
    const kinds = status.kinds.filter((kind) => !withheld.includes(kind));
    const lines: string[] = [];
    let rowCount = 0;
    let first: ModuleExportFile | null = null;
    for (const kind of kinds) {
        const before = rowCount;
        const read = await collectModuleExport(moduleId, kind, (cursor) => fetchPageOf(kind, cursor), (rows) => onProgress?.(kind, before + rows), wait);
        if (!read.ok) return read;
        first ??= read.file;
        for (const record of read.file.rows) lines.push(`${JSON.stringify({ kind, record })}\n`);
        rowCount += read.file.rowCount;
    }
    const exportedAt = first?.exportedAt ?? new Date().toISOString();
    const about = { contract: first?.contract ?? null, module: moduleId, exportedAt, rowCount, kinds, ...(withheld.length > 0 && { withheld }) };
    return { ok: true, file: { module: moduleId, exportedAt, rowCount, lines: [`${JSON.stringify(about)}\n`, ...lines] } };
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
    saveBlob(blob, moduleExportFileName(file));
}

/** Save the whole module's file in the browser: `pm-everything-2027-03-01.jsonl`. */
export function downloadWholeModuleExport(file: WholeModuleExport): void {
    const name = moduleExportFileName({ module: file.module, kind: 'everything', exportedAt: file.exportedAt });
    saveBlob(new Blob([...file.lines], { type: 'application/x-ndjson' }), `${name}l`);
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
    firms: 'firms',
    'account-people': 'accountPeople',
    leads: 'leads',
    deals: 'deals',
    'quote-revisions': 'quoteRevisions',
    settings: 'settings',
    teams: 'teams',
    calendars: 'calendars',
    cycles: 'cycles',
    'item-types': 'itemTypes',
    'type-fields': 'typeFields',
    labels: 'labels',
    'recipient-lists': 'recipientLists',
    goals: 'goals',
    initiatives: 'initiatives',
    projects: 'projects',
    'key-prefixes': 'keyPrefixes',
    milestones: 'milestones',
    'custom-fields': 'customFields',
    items: 'items',
    'item-links': 'itemLinks',
    'item-relations': 'itemRelations',
    'item-old-keys': 'itemOldKeys',
    'item-history': 'itemHistory',
    'imported-changes': 'importedChanges',
    repeats: 'repeats',
    reviews: 'reviews',
    comments: 'comments',
    mentions: 'mentions',
    pages: 'pages',
    'page-versions': 'pageVersions',
    files: 'files',
    'time-entries': 'timeEntries',
    timesheets: 'timesheets',
    rates: 'rates',
    capacity: 'capacity',
    'time-off': 'timeOff',
    checklists: 'checklists',
    'checklist-versions': 'checklistVersions',
    'checklist-records': 'checklistRecords',
    'intake-forms': 'intakeForms',
    'intake-requests': 'intakeRequests',
    'status-report-definitions': 'statusReportDefinitions',
    'status-reports': 'statusReports',
    'automation-rules': 'automationRules',
    'item-templates': 'itemTemplates',
    'project-templates': 'projectTemplates',
    views: 'views',
    dashboards: 'dashboards',
    webhooks: 'webhooks',
    equipment: 'equipment',
    'agent-sessions': 'agentSessions',
    'agent-entries': 'agentEntries',
    imports: 'imports',
    'imported-records': 'importedRecords',
    members: 'members',
    'parties-and-items': 'partiesAndItems',
    books: 'books',
    sales: 'sales',
    purchasing: 'purchasing',
    documents: 'documents',
    stock: 'stock',
    'stock-value': 'stockValue',
    assets: 'assets',
    tax: 'tax',
    filings: 'filings',
    closing: 'closing',
    cutover: 'cutover',
    bank: 'bank',
    payments: 'payments',
    'payroll-payments': 'payrollPayments',
    employment: 'employment',
    absence: 'absence',
    payroll: 'payroll',
    payslips: 'payslips',
    declarations: 'declarations',
    'sick-pay': 'sickPay',
    'salary-accounts': 'salaryAccounts',
};
