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
 * minute. So the pages are asked for at a pace that leaves the owner's other pages room
 * (`myTurn`), an answer of 429 is waited out, and the same page is asked for again
 * (Islestone module 8.3a). A lost connection or a release of the application in the
 * middle is waited out as well: a page is a read, so asking twice changes nothing. A
 * module with many kinds is also collected whole, into one file with a record a line
 * that names its kind (`collectWholeModuleExport`).
 *
 * The records become the file's text page by page (`pieceWriter`), so a million of them
 * need not fit in the page's memory (#7019).
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { CommercialPhase } from '@/lib/billing/module-plans';
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { ModuleExportPageResult, ModuleExportStatus } from '@/app-layer/usecases/module-owner-export';
import { saveBlob } from '@/lib/save-blob';

/** The most pages one kind is collected from: 5,000 of 200 rows, about an hour at the pace below. */
export const MODULE_EXPORT_MAX_PAGES = 5_000;

/** How often in a row one page is asked for again after a 429, and the longest wait between. */
const MAX_WAITS = 5;
const LONGEST_WAIT_S = 90;
/** The waits before a page that nothing answered is asked for again: five minutes in all, and a release takes the application away for one to three. */
const UNANSWERED_WAITS_S: readonly number[] = [5, 15, 30, 60, 90, 90];
/** A 500 is the application's own answer and seldom passes. */
const WAITS_AFTER_A_500 = 2;

/** This many pages are asked for at once. After them some 85 a minute, of the 120 reads that everything the owner has open in the workspace may ask for together. */
const PAGES_AT_ONCE = 20;
const MS_A_PAGE = 700;

/** The turns that are left, below nothing once some are promised ahead, and when that was so. */
export interface PageTurns {
    left: number;
    at: number;
}
export const allTurns = (): PageTurns => ({ left: PAGES_AT_ONCE, at: 0 });
/** One pace for the whole page: two modules exported at once share the one read limit. */
const TURNS = allTurns();

const pause = (seconds: number) => new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));

/** How a collection waits, and who hears that nothing answers. */
export interface HowToCollect {
    readonly wait?: (seconds: number) => Promise<void>;
    /** The waits before a page that nothing answered is asked for again; none for a list somebody is looking at. */
    readonly unansweredWaits?: readonly number[];
    /** `true` once a page went unanswered and will be asked for again, `false` once one is answered. */
    readonly onUnanswered?: (unanswered: boolean) => void;
    /** The turns it takes its own from: the whole page's, but in a test. */
    readonly turns?: PageTurns;
}

interface Answered {
    readonly res: Response;
    /** `null` for a body that is no JSON. */
    readonly body: unknown;
}

/** One question and its whole answer; `null` when nothing answered, or the answer broke off. */
async function answerTo(fetchPage: () => Promise<Response>): Promise<Answered | null> {
    const res = await fetchPage().catch(() => null);
    if (res === null) return null;
    try {
        return { res, body: await res.json() };
    } catch (error) {
        return error instanceof SyntaxError ? { res, body: null } : null;
    }
}

/** The page, once the read limit lets it through and somebody answers; `null` when nobody did in all that time. */
async function askUntilAnswered(fetchPage: () => Promise<Response>, { wait = pause, unansweredWaits = UNANSWERED_WAITS_S, onUnanswered }: HowToCollect): Promise<Answered | null> {
    let limited = 0;
    let broken = 0;
    let unanswered = 0;
    for (;;) {
        const got = await answerTo(fetchPage);
        if (got?.res.status === 429 && limited < MAX_WAITS) {
            limited += 1;
            const asked = Number(got.res.headers.get('Retry-After'));
            await wait(Number.isFinite(asked) && asked > 0 ? Math.min(asked, LONGEST_WAIT_S) : 10);
            continue;
        }
        // Counted by itself: the first answers after a release may be a 502, a 502 and then one 500.
        if (got?.res.status === 500) broken += 1;
        const again = got === null || got.res.status > 500 || (got.res.status === 500 && broken <= WAITS_AFTER_A_500);
        if (!again || unanswered >= unansweredWaits.length) {
            if (unanswered > 0) onUnanswered?.(false);
            return got;
        }
        onUnanswered?.(true);
        await wait(unansweredWaits[unanswered]!);
        unanswered += 1;
    }
}

/** Waits before a page until it is its turn. A turn comes back every `MS_A_PAGE`. */
async function myTurn({ wait = pause, turns = TURNS }: HowToCollect): Promise<void> {
    const now = performance.now();
    turns.left = Math.min(PAGES_AT_ONCE, turns.left + (now - turns.at) / MS_A_PAGE) - 1;
    turns.at = now;
    if (turns.left < 0) await wait((-turns.left * MS_A_PAGE) / 1000);
}

/** The text that is held in memory before it becomes a piece of the file. */
const PIECE_CHARS = 4 * 1024 * 1024;

/** A long text as pieces, each a Blob, which a browser keeps on the disk once there are many. */
function pieceWriter() {
    const pieces: Blob[] = [];
    let text = '';
    const close = () => {
        if (text !== '') pieces.push(new Blob([text]));
        text = '';
    };
    return {
        write(more: string) {
            text += more;
            if (text.length >= PIECE_CHARS) close();
        },
        end(): readonly Blob[] {
            close();
            return pieces;
        },
    };
}

/** Whether the browser still holds every piece: one that ran out of disk makes the Blob all the same, and it cannot be read. */
export async function piecesAreKept(pieces: readonly Blob[]): Promise<boolean> {
    for (const piece of pieces) {
        const kept = await new Promise<boolean>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(true);
            reader.onerror = () => resolve(false);
            reader.readAsArrayBuffer(piece.slice(-1));
        });
        if (!kept) return false;
    }
    return true;
}

/** What the downloaded file holds. */
export interface ModuleExportFile {
    readonly contract: string;
    readonly module: GrantedModuleId;
    readonly kind: string;
    /** When the first page was read. */
    readonly exportedAt: string;
    /** When the last one was: what changed between the two may stand in the file or not. */
    readonly readUntil: string;
    readonly rowCount: number;
    /** The records as JSON, one a line, with a comma between two. */
    readonly rows: readonly Blob[];
}

type NoExport =
    /** The server refused a page: its body, for the refusal's sentence. */
    | { readonly ok: false; readonly kind: 'REFUSED'; readonly body: unknown }
    /** A page could not be read, or did not answer for this export. */
    | { readonly ok: false; readonly kind: 'FAILED' }
    | { readonly ok: false; readonly kind: 'TOO_LARGE' };

export type ModuleExportCollection = { readonly ok: true; readonly file: ModuleExportFile } | NoExport;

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

/** Read every page of one kind in order and hand its rows on; `fetchPage` asks for the page after a cursor (`null`: the first). */
async function readEveryPage(
    moduleId: GrantedModuleId,
    kind: string,
    fetchPage: (cursor: string | null) => Promise<Response>,
    onRows: (rows: ModuleExportPageResult['rows'], rowsSoFar: number) => void,
    how: HowToCollect,
): Promise<{ readonly ok: true; readonly contract: string; readonly exportedAt: string; readonly readUntil: string; readonly rowCount: number } | NoExport> {
    const seen = new Set<string>();
    let cursor: string | null = null;
    let first: Pick<ModuleExportPageResult, 'contract' | 'exportedAt'> | null = null;
    let rowCount = 0;
    for (let pages = 0; pages < MODULE_EXPORT_MAX_PAGES; pages += 1) {
        const after = cursor;
        await myTurn(how);
        const answered = await askUntilAnswered(() => fetchPage(after), how);
        if (answered === null) return { ok: false, kind: 'FAILED' };
        const { res, body: page } = answered;
        if (!res.ok) return { ok: false, kind: 'REFUSED', body: res.status >= 500 ? null : page };
        if (!isPage(page) || page.module !== moduleId || page.kind !== kind) return { ok: false, kind: 'FAILED' };
        if (first && page.contract !== first.contract) return { ok: false, kind: 'FAILED' };
        first ??= { contract: page.contract, exportedAt: page.exportedAt };
        rowCount += page.rows.length;
        onRows(page.rows, rowCount);
        if (page.nextCursor === null) return { ok: true, ...first, readUntil: page.exportedAt, rowCount };
        if (seen.has(page.nextCursor)) return { ok: false, kind: 'FAILED' };
        seen.add(page.nextCursor);
        cursor = page.nextCursor;
    }
    return { ok: false, kind: 'TOO_LARGE' };
}

/** Every page of one kind as one file; `onProgress` hears the rows read so far. */
export async function collectModuleExport(
    moduleId: GrantedModuleId,
    kind: string,
    fetchPage: (cursor: string | null) => Promise<Response>,
    onProgress?: (rowsSoFar: number) => void,
    how: HowToCollect = {},
): Promise<ModuleExportCollection> {
    const text = pieceWriter();
    const read = await readEveryPage(
        moduleId,
        kind,
        fetchPage,
        (rows, rowsSoFar) => {
            for (const [i, row] of rows.entries()) text.write(`${rowsSoFar - rows.length + i === 0 ? '' : ',\n'}${JSON.stringify(row)}`);
            onProgress?.(rowsSoFar);
        },
        how,
    );
    if (!read.ok) return read;
    const { contract, exportedAt, readUntil, rowCount } = read;
    return { ok: true, file: { contract, module: moduleId, kind, exportedAt, readUntil, rowCount, rows: text.end() } };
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
export async function readExportFilesPage(fetchPage: () => Promise<Response>): Promise<NamedExportFilesPage> {
    const { res, body: page } = (await askUntilAnswered(fetchPage, { unansweredWaits: [] })) ?? {};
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
    readonly readUntil: string;
    readonly rowCount: number;
    /** The first line says what the file is; every other holds one record and names its kind. */
    readonly lines: readonly Blob[];
}

export type WholeModuleExportCollection = { readonly ok: true; readonly file: WholeModuleExport } | NoExport;

/**
 * Read every page of every kind, in order; a refusal at any page makes no file. A kind the
 * owner lacks the access for is left out, and the file's first line names it (`withheld`).
 */
export async function collectWholeModuleExport(
    status: Pick<Extract<ModuleExportStatus, { open: true }>, 'module' | 'kinds' | 'withheld'>,
    fetchPageOf: (kind: string, cursor: string | null) => Promise<Response>,
    onProgress?: (kind: string, rowsSoFar: number) => void,
    how: HowToCollect = {},
): Promise<WholeModuleExportCollection> {
    const moduleId = status.module;
    const withheld = status.withheld.map((w) => w.kind);
    const kinds = status.kinds.filter((kind) => !withheld.includes(kind));
    const text = pieceWriter();
    let rowCount = 0;
    let first: { readonly contract: string; readonly exportedAt: string } | null = null;
    let readUntil: string | null = null;
    for (const kind of kinds) {
        const before = rowCount;
        const read = await readEveryPage(
            moduleId,
            kind,
            (cursor) => fetchPageOf(kind, cursor),
            (rows, rowsSoFar) => {
                for (const record of rows) text.write(`${JSON.stringify({ kind, record })}\n`);
                onProgress?.(kind, before + rowsSoFar);
            },
            how,
        );
        if (!read.ok) return read;
        first ??= read;
        readUntil = read.readUntil;
        rowCount += read.rowCount;
    }
    const exportedAt = first?.exportedAt ?? new Date().toISOString();
    readUntil ??= exportedAt;
    const about = { contract: first?.contract ?? null, module: moduleId, exportedAt, readUntil, rowCount, kinds, ...(withheld.length > 0 && { withheld }) };
    return { ok: true, file: { module: moduleId, exportedAt, readUntil, rowCount, lines: [new Blob([`${JSON.stringify(about)}\n`]), ...text.end()] } };
}

/** `crm-accounts-2026-12-19.json`: the module, the kind and the day it was read. */
export function moduleExportFileName(file: Pick<ModuleExportFile, 'module' | 'kind' | 'exportedAt'>): string {
    const day = /^\d{4}-\d{2}-\d{2}/.exec(file.exportedAt)?.[0] ?? 'export';
    const kind = file.kind.replace(/[^a-z0-9-]/gi, '') || 'records';
    return `${file.module.toLowerCase()}-${kind}-${day}.json`;
}

/** Save the file in the browser. */
export function downloadModuleExport(file: ModuleExportFile): void {
    const { rows, ...about } = file;
    // The rows come last, so what the file is stands before them.
    const head = JSON.stringify(about).slice(0, -1);
    saveBlob(new Blob([`${head},"rows":[\n`, ...rows, '\n]}\n'], { type: 'application/json' }), moduleExportFileName(file));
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
