/**
 * What moving a company to ERP takes (Inflect Business P27.3): the checklist of
 * a cutover, who signs, what is frozen, and the closed codes it ends with.
 * Pure, but server code: `lib/erp/books` reads `node:crypto`. The usecases read
 * the records and store the answers, and a screen gets the answer from them.
 */
import { canonicalJson } from '@/lib/canonical-json';
import { isPeriodCode, nextPeriodCode, periodOfDay } from '@/lib/erp/books';
import type { ErpArea } from './areas';

// ─── The cutover day ──────────────────────────────────────────────────────

/** Areas that change over only on the first day of a month: a month has one sales ledger and one payroll. */
export const ERP_MONTH_START_AREAS = ['SALES', 'PAYROLL'] as const satisfies readonly ErpArea[];

/** Why the areas may not change over on the day, or null. */
export function cutoverDayRefusal(day: string, areas: readonly ErpArea[]): 'ERP_CUTOVER_MONTH_START' | null {
    return !day.endsWith('-01') && areas.some((a) => (ERP_MONTH_START_AREAS as readonly string[]).includes(a)) ? 'ERP_CUTOVER_MONTH_START' : null;
}

/** The months whose comparison still says something about a cutover on the day: the three before it. */
export function certificateMonths(cutoverDay: string): string[] {
    const month = periodOfDay(cutoverDay);
    let [year, number] = [Number(month.slice(0, 4)), Number(month.slice(5, 7))];
    const out: string[] = [];
    for (let i = 0; i < 3; i++) {
        [year, number] = number === 1 ? [year - 1, 12] : [year, number - 1];
        out.push(`${String(year).padStart(4, '0')}-${String(number).padStart(2, '0')}`);
    }
    return out.filter(isPeriodCode);
}

// ─── НАП's services ───────────────────────────────────────────────────────

/** The area each НАП service belongs to. */
export const ERP_SERVICE_AREA = {
    VAT_RETURN: 'FILINGS', VIES_RETURN: 'FILINGS', CIT_ANNUAL_RETURN: 'FILINGS', SAF_T: 'FILINGS',
    SOCIAL_INSURANCE_DECLARATION: 'PAYROLL', EMPLOYMENT_REGISTER: 'PAYROLL',
} as const satisfies Record<string, ErpArea>;
export type ErpCutoverService = keyof typeof ERP_SERVICE_AREA;

/**
 * The services a cutover answers for: the ones every company in the area has,
 * and the ones the book's own records name (`named`). The shorter set-up asks
 * only for the services in use now, and falls back to the rest when none is.
 */
export function cutoverServices(areas: readonly ErpArea[], facts: { vatRegistered: boolean; named: readonly string[] }, setupKind: string = 'FULL'): ErpCutoverService[] {
    const of = (wanted: readonly string[]) => (Object.keys(ERP_SERVICE_AREA) as ErpCutoverService[]).filter((s) => wanted.includes(s) && areas.includes(ERP_SERVICE_AREA[s]));
    const inUse = [...(facts.vatRegistered ? ['VAT_RETURN'] : []), ...facts.named];
    const now = of(inUse);
    return setupKind === 'BY_HAND' && now.length > 0 ? now : of(['CIT_ANNUAL_RETURN', 'SOCIAL_INSURANCE_DECLARATION', 'EMPLOYMENT_REGISTER', ...inUse]);
}

// ─── The checklist ────────────────────────────────────────────────────────

export const ERP_CUTOVER_ITEM_CODES = [
    'MIGRATION_ACCEPTED', 'PARALLEL_CERTIFIED', 'DRILL', 'SERVICE_SIGN_OFF', 'DEADLINE_OWNER', 'RECEIPTS_RESOLVED', 'EFFECTS_SETTLED',
    'NUMBERS_CONTINUE', 'QUEUES_DRAINED', 'CAPACITY_BUDGETED', 'BACKUP_RUNNING', 'RETENTION_DOCUMENTED', 'CRM_HANDOFF', 'CRM_DISCONNECT',
] as const;
export type ErpCutoverItemCode = (typeof ERP_CUTOVER_ITEM_CODES)[number];

/** Read from the records every time. Nobody answers them. */
export const ERP_CUTOVER_SYSTEM_CODES = ['MIGRATION_ACCEPTED', 'PARALLEL_CERTIFIED', 'DRILL', 'EFFECTS_SETTLED', 'QUEUES_DRAINED'] as const satisfies readonly ErpCutoverItemCode[];

export function isSystemCode(code: string): boolean {
    return (ERP_CUTOVER_SYSTEM_CODES as readonly string[]).includes(code);
}

/** The drills every cutover needs, and the ones a company that files with НАП needs too. */
export const ERP_CUTOVER_DRILLS = ['RESTORE', 'SECOND_WRITER', 'ROLLBACK', 'CORRECTION', 'CAPACITY'] as const;
export const ERP_CUTOVER_FILING_DRILLS = ['NAP_OUTAGE', 'REJECTED_FILE', 'AUTHORIZED_FALLBACK', 'DEADLINE_TIMEOUT', 'SIGNER_LOST'] as const;
/** What a person who uploads the files still has to know how to do. */
export const ERP_BY_HAND_DRILLS = ['CORRECTION'] as const satisfies readonly (typeof ERP_CUTOVER_DRILLS)[number][];
export const ERP_BY_HAND_FILING_DRILLS = ['REJECTED_FILE'] as const satisfies readonly (typeof ERP_CUTOVER_FILING_DRILLS)[number][];

/** The task's title per line. Plain English, like every task a module opens. */
export const ERP_CUTOVER_ITEM_TITLES: Record<ErpCutoverItemCode, string> = {
    MIGRATION_ACCEPTED: 'bring over the former records and accept them',
    PARALLEL_CERTIFIED: 'compare one month with the former system',
    DRILL: 'practise what can go wrong',
    SERVICE_SIGN_OFF: 'prove the tax service works',
    DEADLINE_OWNER: 'name who keeps the deadlines, and a backup',
    RECEIPTS_RESOLVED: 'settle what the tax agency has not answered',
    EFFECTS_SETTLED: 'settle everything sent and not confirmed',
    NUMBERS_CONTINUE: 'state the last invoice number used',
    QUEUES_DRAINED: 'let waiting work finish',
    CAPACITY_BUDGETED: 'check there is room for the work',
    BACKUP_RUNNING: 'check the backups run',
    RETENTION_DOCUMENTED: 'write down where the former records are kept',
    CRM_HANDOFF: 'check CRM hands its sales over',
    CRM_DISCONNECT: 'check CRM stops issuing elsewhere',
};

export interface CutoverLine {
    readonly itemCode: ErpCutoverItemCode;
    /** The drill or the service the line is about; empty where there is one line. */
    readonly itemSubject: string;
}

export interface CutoverScope {
    readonly areas: readonly ErpArea[];
    readonly withCrm: boolean;
    /** False for a new company, which has nothing to bring over. */
    readonly formerSystem: boolean;
    readonly services: readonly ErpCutoverService[];
    readonly setupKind: string;
}

/** Every line of the checklist, in the order it is read. */
export function cutoverLines(scope: CutoverScope): CutoverLine[] {
    const one = (itemCode: ErpCutoverItemCode): CutoverLine => ({ itemCode, itemSubject: '' });
    const each = (itemCode: ErpCutoverItemCode, subjects: readonly string[]): CutoverLine[] => subjects.map((itemSubject) => ({ itemCode, itemSubject }));
    const files = scope.areas.includes('FILINGS') || scope.areas.includes('PAYROLL');
    const full = scope.setupKind !== 'BY_HAND';
    const drills = full ? [...ERP_CUTOVER_DRILLS, ...(files ? ERP_CUTOVER_FILING_DRILLS : [])] : [...ERP_BY_HAND_DRILLS, ...(files ? ERP_BY_HAND_FILING_DRILLS : [])];
    return [
        ...(scope.formerSystem ? [one('MIGRATION_ACCEPTED')] : []),
        ...(full ? [one('PARALLEL_CERTIFIED')] : []),
        ...each('DRILL', drills),
        ...each('SERVICE_SIGN_OFF', scope.services),
        ...each('DEADLINE_OWNER', scope.services),
        one('RECEIPTS_RESOLVED'),
        one('EFFECTS_SETTLED'),
        ...(scope.areas.includes('SALES') ? [one('NUMBERS_CONTINUE')] : []),
        one('QUEUES_DRAINED'),
        ...(full ? [one('CAPACITY_BUDGETED')] : []),
        one('BACKUP_RUNNING'),
        one('RETENTION_DOCUMENTED'),
        ...(scope.withCrm ? [one('CRM_HANDOFF'), one('CRM_DISCONNECT')] : []),
    ];
}

/** Lines a person may answer NOT_NEEDED, with a reference: only what a former system would have left behind, and only when there was none. */
export function notNeededAllowed(code: string, formerSystem: boolean): boolean {
    return !formerSystem && ['PARALLEL_CERTIFIED', 'RECEIPTS_RESOLVED', 'NUMBERS_CONTINUE'].includes(code);
}

/** The greatest number a Bulgarian document can have: ten digits. */
export const ERP_LAST_NUMBER_MAX = 9_999_999_999;

export function isLastNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= ERP_LAST_NUMBER_MAX;
}

// ─── Who signs ────────────────────────────────────────────────────────────

export const ERP_CUTOVER_CAPACITIES = [
    'OWNER', 'CONTROLLER', 'ACCOUNTANT', 'PAYROLL_REVIEWER', 'TREASURY_APPROVER', 'OPERATIONS_LEAD', 'SECURITY_LEAD',
] as const;
export type ErpCutoverCapacity = (typeof ERP_CUTOVER_CAPACITIES)[number];

/** Every capacity that signs a cutover of the areas. All of them are needed. */
export function capacitiesFor(areas: readonly ErpArea[], setupKind: string): ErpCutoverCapacity[] {
    if (setupKind === 'BY_HAND') return ['OWNER', 'CONTROLLER', 'ACCOUNTANT'];
    return ERP_CUTOVER_CAPACITIES.filter((c) =>
        c === 'PAYROLL_REVIEWER' ? areas.includes('PAYROLL') : c === 'TREASURY_APPROVER' ? areas.includes('PAYMENTS') : true);
}

// ─── What is frozen ───────────────────────────────────────────────────────

export const ERP_FREEZE_CONTRACT = 'inflect-erp-freeze/1';

/**
 * The parts of the figures. The first five move only by acts a freeze stops, one
 * per area. The rest also move by work a freeze lets go on (a journal, a goods
 * receipt), so they are compared only until ERP writes in some area of the book.
 */
export const ERP_AREA_FIGURES = { SALES: 'numbering', PAYMENTS: 'payments', FILINGS: 'filings', PAYROLL: 'payroll', STOCK: 'dispatches' } as const satisfies Record<ErpArea, string>;
export const ERP_SHARED_FIGURES = ['sources', 'openItems', 'stock', 'tax', 'ledger'] as const;
export type ErpFigureSection = (typeof ERP_AREA_FIGURES)[ErpArea] | (typeof ERP_SHARED_FIGURES)[number];
export const ERP_FIGURE_SECTIONS: readonly ErpFigureSection[] = [...Object.values(ERP_AREA_FIGURES), ...ERP_SHARED_FIGURES];

/** Counts, totals, numbers and hashes. Totals are text, because a sum can pass what a JSON number holds. */
export type ErpFigures = Readonly<Record<ErpFigureSection, unknown>>;

export interface FrozenLine extends CutoverLine {
    readonly itemStatus: string;
    readonly evidenceReference: string | null;
    readonly validUntil: string | null;
    readonly ownerUserId: string | null;
    readonly backupUserId: string | null;
    readonly formerLastNumber: number | null;
}

export interface ErpFreezeContent {
    readonly contract: typeof ERP_FREEZE_CONTRACT;
    readonly cutoverId: string;
    /** Part of the hash, so every freeze is signed for itself. */
    readonly frozenAt: string;
    readonly cutoverDay: string;
    readonly areas: readonly ErpArea[];
    /** Named only for the shorter set-up, so a full one keeps the hash it always had. */
    readonly setupKind?: 'BY_HAND';
    readonly figures: ErpFigures;
    readonly checklist: readonly FrozenLine[];
}

/** What a freeze stored, and nothing else, reads as one. */
export function isFreezeContent(v: unknown): v is ErpFreezeContent {
    const f = v as Partial<ErpFreezeContent> | null | undefined;
    return typeof f === 'object' && f !== null && f.contract === ERP_FREEZE_CONTRACT && Array.isArray(f.areas) && Array.isArray(f.checklist)
        && typeof f.figures === 'object' && f.figures !== null;
}

export function freezeContent(input: Omit<ErpFreezeContent, 'contract'>): ErpFreezeContent {
    return { contract: ERP_FREEZE_CONTRACT, ...input };
}

/** The sections that read differently now, among the ones named. */
export function movedSections(was: Partial<ErpFigures>, now: ErpFigures, only: readonly ErpFigureSection[] = ERP_FIGURE_SECTIONS): ErpFigureSection[] {
    return only.filter((s) => canonicalJson(was[s] ?? null) !== canonicalJson(now[s]));
}

/**
 * What is compared when an area starts. Everything while the book stands still.
 * Once ERP writes in any area of the book its daily work moves the rest, so only
 * the area's own part must be as it was signed. Goods come and go during a
 * freeze, so what the warehouses hold and sent out is compared only when the
 * stock changes over too; its value in the books is in the ledger anyway.
 */
export function sectionsToCompare(area: ErpArea, bookStandsStill: boolean, areas: readonly ErpArea[]): readonly ErpFigureSection[] {
    if (!bookStandsStill) return [ERP_AREA_FIGURES[area]];
    return areas.includes('STOCK') ? ERP_FIGURE_SECTIONS : ERP_FIGURE_SECTIONS.filter((s) => s !== 'dispatches' && s !== 'stock');
}

// ─── How it ends ──────────────────────────────────────────────────────────

export const ERP_CUTOVER_CLOSED_CODE = 'FIRST_MONTH_CLOSED';
export const ERP_CUTOVER_ABANDON_CODES = ['PLANNED_IN_ERROR', 'POSTPONED', 'STAYS_WITH_FORMER_SYSTEM', 'RECORDS_NOT_READY'] as const;
export type ErpCutoverAbandonCode = (typeof ERP_CUTOVER_ABANDON_CODES)[number];
export const ERP_AREA_RETURN_CODES = ['FIGURES_WRONG', 'SERVICE_NOT_WORKING', 'PEOPLE_NOT_READY', 'STARTED_IN_ERROR'] as const;
export type ErpAreaReturnCode = (typeof ERP_AREA_RETURN_CODES)[number];
export const ERP_CUTOVER_ALL_RETURNED_CODE = 'ALL_AREAS_RETURNED';

/** Whether a cutover may be closed: every area has settled, and at least one stayed with ERP. */
export function mayCloseAreas(states: readonly string[]): boolean {
    return states.includes('NATIVE') && states.every((s) => s !== 'PLANNED' && s !== 'FROZEN');
}

/** The first day of the month after the cutover's, for a screen that says when it can be closed. */
export function firstCloseDay(cutoverDay: string): string {
    return `${nextPeriodCode(periodOfDay(cutoverDay))}-01`;
}
