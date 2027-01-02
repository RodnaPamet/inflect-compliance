/** What the inventory routes take (Infleqt Audit 7a to 7e). */
import { z } from 'zod';
import { COMPARE_WHICH } from '@/lib/audit-inventory/margin-compare';
import { COUNT_MOMENTS, COUNT_NOTE_MAX, ENTRY_KINDS, MEMO_ANSWERS, MEMO_NOTE_MAX, MEMO_QUESTIONS, PLACE_NAMES_MAX, PLACE_NOTE_MAX, PLACE_TEXT_MAX, REASON_MAX, REMARK_CODES, SET_ASIDE_CODES, SPOT_MAX, TYPED_MAX, hasQuantity } from '@/lib/audit-inventory/count';
import { CERTAINTIES, COUNT_PLACES_CHOSEN_MAX } from '@/lib/audit-inventory/draw';
import { LEDGER_LISTS_MAX, LEDGER_NOTE_MAX, LEDGER_TEXT_MAX } from '@/lib/audit-inventory/ledger';
import { CONCLUSION_MAX, DECISION_CODES_OFFERED, DECISION_NOTE_MAX } from '@/lib/audit-inventory/results';
import { REGISTER_LOOKS, REGISTER_ORDERS, REGISTER_SEARCH_MAX, readGroupChoice } from '@/lib/audit-inventory/register';
import { RESULTS_LISTED_MAX, RUN_PROCEDURES, RUN_SET_ASIDE_CODES, VALUATION_DECISION_CODES } from '@/lib/audit-inventory/runs';
import { MARGIN_DECISION_CODES, MARGIN_FOUND, MARGIN_OUTCOMES, MARGIN_PERIODS } from '@/lib/audit-inventory/margin';
import { AGEING_DAYS_MAX, AGEING_DECISION_CODES, AGEING_FOUND, AGEING_OUTCOMES, MOVEMENT_FILES_MAX } from '@/lib/audit-inventory/ageing';
import { GROUPS_CHOSEN_MAX, LATER_DAYS_MAX, VALUATION_FOUND, VALUATION_OUTCOMES } from '@/lib/audit-inventory/valuation';
import { CUTOFF_DAYS_PROPOSED, CUTOFF_DOC_NO_MAX, CUTOFF_FLOWS, CUTOFF_NOTE_MAX } from '@/lib/audit-inventory/cutoff';
import { FOLLOW_UPS_PER_ACT, FOLLOW_UP_KINDS, FOLLOW_UP_TEXT_MAX, FOLLOW_UP_TITLE_MAX } from '@/lib/audit-inventory/follow-ups';
import { COMPARISON_DECISION_CODES, COMPARISON_FOUND, COMPARISON_MOVEMENT_FILES_MAX, COMPARISON_OUTCOMES } from '@/lib/audit-inventory/count-comparison';

/** Postgres keeps no NUL. */
const plainText = (max: number, min = 0) => z.string().min(min).max(max).refine((text) => !text.includes('\u0000'));
const id = plainText(64, 1);

export const InventoryAuditQuerySchema = z.object({ auditId: id }).strict();
export const InventoryListQuerySchema = z.object({ datasetId: id }).strict();

export const InventoryItemsQuerySchema = z
    .object({
        datasetId: id,
        q: plainText(REGISTER_SEARCH_MAX).optional(),
        /** `=Tyres`, encoded, or `none`. */
        group: plainText(1_000)
            .refine((choice) => {
                const group = readGroupChoice(choice);
                return group === null || (group !== undefined && !group.includes('\u0000'));
            })
            .optional(),
        look: z.enum(REGISTER_LOOKS).optional(),
        order: z.enum(REGISTER_ORDERS).default('code'),
        /** By code, the last code shown; by value, how many were shown. */
        after: plainText(100).optional(),
        /** Search the names of a long list too, which can take seconds. */
        names: z.enum(['1']).optional(),
    })
    .strict()
    .refine(({ order, after }) => order === 'code' || after === undefined || /^\d{1,5}$/.test(after));
export type InventoryItemsQuery = z.infer<typeof InventoryItemsQuerySchema>;

export const InventoryItemQuerySchema = z.object({ datasetId: id, code: plainText(100, 1) }).strict();

export const RecordLedgerBalanceSchema = z
    .object({
        auditId: id,
        /** The stock lists this one balance covers. */
        datasetIds: z.array(id).min(1).max(LEDGER_LISTS_MAX).refine((ids) => new Set(ids).size === ids.length),
        /** Decimal text with a point: `2512000.5`. */
        balance: z.string().regex(/^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,2})?$/),
        accounts: plainText(LEDGER_TEXT_MAX).refine((text) => text.trim() !== ''),
        readFrom: plainText(LEDGER_TEXT_MAX).refine((text) => text.trim() !== ''),
        note: plainText(LEDGER_NOTE_MAX).nullable().default(null),
        /** One for each thing the person records: the same request sent again records nothing more. */
        commandKey: plainText(64, 8),
    })
    .strict();
export type RecordLedgerBalanceInput = z.infer<typeof RecordLedgerBalanceSchema>;

// ─── Test counts (7b) ───

const commandKey = plainText(64, 8);
/** A day that exists: `2026-02-30` is none. */
const calendarDay = z.iso.date();
/** A place as the list names it; `''` is what has none. */
const placeName = plainText(PLACE_TEXT_MAX);
const COUNT_LABEL_MAX = 120;
const ITEM_CODE_MAX = 100;
const ITEM_NAME_MAX = 300;
const ITEM_UNIT_MAX = 100;

const drawShared = {
    datasetId: id,
    /** Empty: every place of the list. */
    places: z.array(placeName).max(COUNT_PLACES_CHOSEN_MAX).refine((places) => new Set(places).size === places.length).default([]),
    /** From the second draw of the same list on. */
    redrawReason: plainText(REASON_MAX).nullable().default(null),
};

export const StartInventoryCountSchema = z
    .object({
        auditId: id,
        label: plainText(COUNT_LABEL_MAX).refine((text) => text.trim() !== ''),
        /** What is proposed for each number. */
        countedOn: calendarDay,
        countMoment: z.enum(COUNT_MOMENTS),
        commandKey,
        draw: z.discriminatedUnion('method', [
            z.object({
                method: z.literal('VALUE'),
                ...drawShared,
                /** The tolerable misstatement, decimal text with a point, above zero. */
                tolerable: z.string().regex(/^(?=.*[1-9])(?:0|[1-9]\d{0,14})(?:\.\d{1,2})?$/),
                certainty: z.union(CERTAINTIES.map((percent) => z.literal(percent)) as [z.ZodLiteral<95>, z.ZodLiteral<90>, z.ZodLiteral<80>]),
                /** Null: as many as the misstatement asks for. */
                asked: z.number().int().nullable().default(null),
                sizeReason: plainText(REASON_MAX).nullable().default(null),
            }).strict(),
            z.object({ method: z.literal('RANDOM'), ...drawShared, asked: z.number().int(), sizeReason: plainText(REASON_MAX).nullable().default(null) }).strict(),
            /** No list yet: each line is typed. The places are the auditor's own. */
            z.object({ method: z.literal('NO_LIST'), places: drawShared.places }).strict(),
        ]),
    })
    .strict();
export type StartInventoryCountInput = z.infer<typeof StartInventoryCountSchema>;

export const SetInventoryCountAsideSchema = z
    .object({ setAside: z.object({ code: z.enum(SET_ASIDE_CODES), note: plainText(REASON_MAX).nullable().default(null) }).strict(), expectedVersion: z.number().int().min(1) })
    .strict();
export type SetInventoryCountAsideInput = z.infer<typeof SetInventoryCountAsideSchema>;

/** A number as a person typed it; the server reads it (`readQuantity`). */
const typedNumber = plainText(TYPED_MAX);
const countedPart = {
    /** For a kind with a quantity: `582`, `1,5` or `12*48+6`. */
    typed: typedNumber.nullable().default(null),
    /** Of these. Empty is none. */
    notClients: typedNumber.default(''),
    damaged: typedNumber.default(''),
    spot: plainText(SPOT_MAX).nullable().default(null),
    countedOn: calendarDay,
    /** The clock of the phone when it was typed. */
    countedAt: z.iso.datetime({ offset: true }).nullable().default(null),
    cameIn: typedNumber.default(''),
    wentOut: typedNumber.default(''),
    fromPaper: z.boolean().default(false),
    note: plainText(COUNT_NOTE_MAX).nullable().default(null),
};

export const RecordInventoryEntrySchema = z
    .object({
        lineId: id,
        kind: z.enum(ENTRY_KINDS),
        /** The round the page shows. */
        round: z.number().int().min(1),
        /** "The same goods again": this opens the next round. */
        again: z.boolean().default(false),
        /** How many parts of this round the page knows of, with those of its own still waiting to be sent. */
        knownParts: z.number().int().min(0),
        /** The part this one corrects. */
        replacesEntryId: id.nullable().default(null),
        remarkCode: z.enum(REMARK_CODES).nullable().default(null),
        ...countedPart,
        /** Who typed it. A number can wait on a phone until somebody else is signed in there; then it is not theirs. */
        typedByUserId: id.nullable().default(null),
        commandKey,
    })
    .strict()
    .refine(({ kind, typed }) => hasQuantity(kind) === (typed !== null), { path: ['typed'] })
    .refine(({ again, kind, replacesEntryId }) => !again || (hasQuantity(kind) && replacesEntryId === null), { path: ['again'] })
    .refine(({ kind, replacesEntryId }) => replacesEntryId === null || (kind !== 'ASKED_AGAIN' && kind !== 'WITHDRAWN'), { path: ['replacesEntryId'] });
export type RecordInventoryEntryInput = z.infer<typeof RecordInventoryEntrySchema>;

export const AddInventoryLineSchema = z
    .object({
        /** `PICKED` from the list, or `FLOOR`: found in the store. */
        basis: z.enum(['PICKED', 'FLOOR']),
        code: plainText(ITEM_CODE_MAX).nullable().default(null),
        /** For something found; what is picked has the list's. */
        name: plainText(ITEM_NAME_MAX).nullable().default(null),
        unit: plainText(ITEM_UNIT_MAX).nullable().default(null),
        place: placeName.default(''),
        /** What was counted of it at once, with the same key. */
        counted: z.object({ ...countedPart, typed: typedNumber }).strict().nullable().default(null),
        commandKey,
    })
    .strict();
export type AddInventoryLineInput = z.infer<typeof AddInventoryLineSchema>;

export const RecordInventoryPlaceSchema = z
    .object({
        /** `''`: the whole count, or what has no place. */
        place: placeName,
        /** The number of the record the page shows, 0 when there is none. The new one replaces it whole. */
        after: z.number().int().min(0),
        /** Corrects the day of everything recorded for this place before now. Null: it stays. */
        correctDay: z.object({ countedOn: calendarDay, countMoment: z.enum(COUNT_MOMENTS) }).strict().nullable().default(null),
        lastReceiptNo: plainText(PLACE_TEXT_MAX).nullable().default(null),
        lastIssueNo: plainText(PLACE_TEXT_MAX).nullable().default(null),
        notBookedYet: plainText(PLACE_NOTE_MAX).nullable().default(null),
        countedByNames: plainText(PLACE_NAMES_MAX).nullable().default(null),
        attendedByNames: plainText(PLACE_NAMES_MAX).nullable().default(null),
        memo: z
            .array(z.object({ question: z.enum(MEMO_QUESTIONS), answer: z.enum(MEMO_ANSWERS).nullable(), note: plainText(MEMO_NOTE_MAX).nullable() }).strict())
            .max(MEMO_QUESTIONS.length)
            .refine((lines) => new Set(lines.map(({ question }) => question)).size === lines.length)
            .default([]),
        commandKey,
    })
    .strict();
export type RecordInventoryPlaceInput = z.infer<typeof RecordInventoryPlaceSchema>;

export const InventoryPrintQuerySchema = z
    .object({
        /** One place, `place=` for what has none; absent: all of them. */
        place: placeName.optional(),
        /** Without lines, to write on. */
        empty: z.enum(['1']).optional(),
    })
    .strict();
export type InventoryPrintQuery = z.infer<typeof InventoryPrintQuerySchema>;

// ─── The results of a test count (7b-2) ───

export const DecideInventoryDifferenceSchema = z
    .object({
        lineId: id,
        /** The difference the page shows, with its sign: the decision speaks of this one. Decimal text. */
        about: z.string().regex(/^-?(?:0|[1-9]\d{0,23})(?:\.\d{1,6})?$/),
        /** The number of the last decision about this line that the page shows, 0 when there is none. */
        after: z.number().int().min(0),
        code: z.enum(DECISION_CODES_OFFERED),
        /** How much of it is no error, as it is typed, without a sign. Null for an `ERROR`, and only then. */
        explained: typedNumber.nullable().default(null),
        note: plainText(DECISION_NOTE_MAX),
        commandKey,
    })
    .strict()
    .refine(({ code, explained }) => (code === 'ERROR') === (explained === null), { path: ['explained'] });
export type DecideInventoryDifferenceInput = z.infer<typeof DecideInventoryDifferenceSchema>;

/** What the results were when they were read; anything recorded since refuses. */
const standsOn = z.string().regex(/^[0-9a-f]{64}$/);

/** Of a count and of a run. */
export const ConcludeInventoryCountSchema = z
    .object({
        conclusion: plainText(CONCLUSION_MAX),
        standsOn,
        /** `lastSignOff` of the results that were read: the last conclusion or review, 0 when there is none. */
        after: z.number().int().min(0),
        commandKey,
    })
    .strict();
export type ConcludeInventoryCountInput = z.infer<typeof ConcludeInventoryCountSchema>;

/** `conclusion`: the number of the one that was read. */
export const ReviewInventoryCountSchema = z.object({ conclusion: z.number().int().min(1), commandKey }).strict();
export type ReviewInventoryCountInput = z.infer<typeof ReviewInventoryCountSchema>;

/** Without a key of its own: the same evidence is attached to the same thing once. */
export const AttachInventoryEvidenceSchema = z.object({ evidenceId: id, /** One number of the count; null for all of it. */ entryId: id.nullable().default(null) }).strict();
export type AttachInventoryEvidenceInput = z.infer<typeof AttachInventoryEvidenceSchema>;

// ─── The calculations over whole lists (7c) ───

export const InventoryRunsQuerySchema = z.object({ auditId: id, procedure: z.enum(RUN_PROCEDURES) }).strict();
export type InventoryRunsQuery = z.infer<typeof InventoryRunsQuerySchema>;

/** Percent, 0 to 99.99. */
const percent = z.string().regex(/^(?:0|[1-9]\d?)(?:\.\d{1,2})?$/);
const ofThePrice = {
    datasetId: id,
    /** Both typed: 0 is a statement and never assumed. */
    sellingCost: percent,
    completionCost: percent,
    /** For prices that include VAT, and only for those. */
    vatRate: percent.nullable(),
};

export const MakeInventoryRunSchema = z
    .object({
        auditId: id,
        procedure: z.literal('VALUATION'),
        datasetId: id,
        /** Null: every product group of the list. In it, null is what has none. */
        groups: z.array(plainText(ITEM_CODE_MAX, 1).nullable()).min(1).max(GROUPS_CHOSEN_MAX).refine((groups) => new Set(groups).size === groups.length).nullable(),
        selling: z
            .discriminatedUnion('from', [
                z.object({ from: z.literal('PRICE_LIST'), ...ofThePrice, discount: percent, later: z.object({ days: z.number().int().min(1).max(LATER_DAYS_MAX), used: z.boolean() }).strict() }).strict(),
                z.object({ from: z.literal('SALES'), ...ofThePrice, firstDay: calendarDay, lastDay: calendarDay, smallestShare: percent }).strict(),
            ])
            .nullable(),
        /** `vatRate` with `includesVat`, and only then. */
        purchases: z.object({ datasetId: id, includesVat: z.boolean(), vatRate: percent.nullable() }).strict().nullable(),
        smallest: z.object({ amount: z.string().regex(/^(?:0|[1-9]\d{0,14})(?:\.\d{1,2})?$/), percent }).strict(),
        commandKey,
    })
    .strict();
export type MakeInventoryRunInput = z.infer<typeof MakeInventoryRunSchema>;

/** Whole days, the auditor's own: no standard sets them. */
const days = z.number().int().min(1).max(AGEING_DAYS_MAX);
/** Years of stock, up to two decimals. */
const years = z.string().regex(/^(?:0|[1-9]\d{0,3})(?:\.\d{1,2})?$/);

export const MakeAgeingRunSchema = z
    .object({
        auditId: id,
        procedure: z.literal('AGEING'),
        datasetId: id,
        groups: z.array(plainText(ITEM_CODE_MAX, 1).nullable()).min(1).max(GROUPS_CHOSEN_MAX).refine((groups) => new Set(groups).size === groups.length).nullable(),
        source: z.discriminatedUnion('from', [
            z
                .object({
                    from: z.literal('MOVEMENTS'),
                    datasetIds: z.array(id).min(1).max(MOVEMENT_FILES_MAX).refine((ids) => new Set(ids).size === ids.length),
                    basis: z.enum(['LAST_ISSUE', 'ANY_MOVEMENT']),
                    /** The movement types that are no purchase, use or sale. In them, null is what has no type. */
                    leftOut: z.array(plainText(ITEM_CODE_MAX, 1).nullable()).max(GROUPS_CHOSEN_MAX).refine((types) => new Set(types).size === types.length),
                })
                .strict(),
            z.object({ from: z.literal('LIST') }).strict(),
        ]),
        slowDays: days,
        obsoleteDays: days,
        yearsLimit: years,
        commandKey,
    })
    .strict();
export type MakeAgeingRunInput = z.infer<typeof MakeAgeingRunSchema>;

/** A test count brought to the day of a stock list (7e). Whether the list is the count's own is the server's to say. */
export const MakeComparisonRunSchema = z
    .object({
        auditId: id,
        procedure: z.literal('COUNT_COMPARISON'),
        countId: id,
        /** The stock list compared with. */
        datasetId: id,
        /** The files of movements of the days between. Empty when every line was counted at the list's day. */
        movements: z.array(id).max(COMPARISON_MOVEMENT_FILES_MAX).refine((ids) => new Set(ids).size === ids.length),
        /** The movement types that only correct the books after a count. In them, null is what has no type. */
        leftOut: z.array(plainText(ITEM_CODE_MAX, 1).nullable()).max(GROUPS_CHOSEN_MAX).refine((types) => new Set(types).size === types.length),
        commandKey,
    })
    .strict();
export type MakeComparisonRunInput = z.infer<typeof MakeComparisonRunSchema>;

/** Margin per product and period, from a file of sales and, for the lines without a cost, purchase costs (8a). */
export const MakeMarginRunSchema = z
    .object({
        auditId: id,
        procedure: z.literal('MARGIN'),
        /** The sales. */
        datasetId: id,
        period: z.enum(MARGIN_PERIODS),
        /** Null: every product group. In it, null is what has none. */
        groups: z.array(plainText(ITEM_CODE_MAX, 1).nullable()).min(1).max(GROUPS_CHOSEN_MAX).refine((groups) => new Set(groups).size === groups.length).nullable(),
        /** For sales whose amounts include VAT, and only for those. */
        vatRate: percent.nullable(),
        /** `vatRate` with `includesVat`, and only then. */
        purchases: z.object({ datasetId: id, includesVat: z.boolean(), vatRate: percent.nullable() }).strict().nullable(),
        /** A margin under this percent of revenue is thin (8b); the form offers 5. */
        thinPercent: percent.refine((value) => Number(value) > 0),
        /** A margin rate that moves by these points or more between two periods moves sharply; the form offers 10. */
        sharpPoints: z.string().regex(/^(?:0|[1-9]\d{0,2})(?:\.\d{1,2})?$/).refine((value) => Number(value) > 0),
        commandKey,
    })
    .strict();
export type MakeMarginRunInput = z.infer<typeof MakeMarginRunSchema>;

/** What `POST …/runs` takes: one of them, by its procedure. */
export const MakeAnyInventoryRunSchema = z.discriminatedUnion('procedure', [MakeInventoryRunSchema, MakeAgeingRunSchema, MakeComparisonRunSchema, MakeMarginRunSchema]);

export const SetInventoryRunAsideSchema = z.object({ setAside: z.object({ code: z.enum(RUN_SET_ASIDE_CODES), note: plainText(REASON_MAX).nullable().default(null) }).strict() }).strict();
export type SetInventoryRunAsideInput = z.infer<typeof SetInventoryRunAsideSchema>;

export const InventoryResultsQuerySchema = z.object({ outcome: z.enum([...VALUATION_OUTCOMES, ...AGEING_OUTCOMES.filter((outcome) => outcome !== 'NOT_TESTED'), ...COMPARISON_OUTCOMES, ...MARGIN_OUTCOMES]), /** Only the items with a decision, or only those without. */ decided: z.enum(['yes', 'no']).optional(), /** The rank of the last row shown. */ after: z.string().regex(/^\d{1,5}$/).optional(), /** Of a margin (8c): `=` and a product group's name, or `-` for the products that name none. */ group: z.string().regex(/^(?:-|=[\s\S]{1,100})$/).optional() }).strict();
export type InventoryResultsQuery = z.infer<typeof InventoryResultsQuerySchema>;
/** A margin beside an earlier one (8d): which, what of it is listed, and the position of the last product shown. */
export const CompareMarginQuerySchema = z.object({ with: z.string().min(1).max(64), which: z.enum(COMPARE_WHICH).optional(), after: z.string().regex(/^\d{1,5}$/).optional() }).strict();
export type CompareMarginQuery = z.infer<typeof CompareMarginQuerySchema>;

export const DecideInventoryResultSchema = z
    .object({
        /** The listed row it is about. */
        outcome: z.enum(VALUATION_FOUND),
        rank: z.number().int().min(1).max(RESULTS_LISTED_MAX),
        /** The number of the last decision about this row that the page shows, 0 when there is none. */
        after: z.number().int().min(0),
        code: z.enum(VALUATION_DECISION_CODES),
        /** How much of the difference is no error, an amount as it is typed, without a sign. Null for an `ERROR`, and only then. */
        explained: typedNumber.nullable().default(null),
        note: plainText(DECISION_NOTE_MAX),
        commandKey,
    })
    .strict()
    .refine(({ code, explained }) => (code === 'ERROR') === (explained === null), { path: ['explained'] });

/** About an aged item: of how much of its value no write-down is needed (owner decision, 2026-12-30). */
export const DecideAgeingResultSchema = z
    .object({
        outcome: z.enum(AGEING_FOUND),
        rank: z.number().int().min(1).max(RESULTS_LISTED_MAX),
        after: z.number().int().min(0),
        code: z.enum(AGEING_DECISION_CODES),
        explained: typedNumber.nullable().default(null),
        note: plainText(DECISION_NOTE_MAX),
        commandKey,
    })
    .strict()
    .refine(({ code, explained }) => (code === 'ERROR') === (explained === null), { path: ['explained'] });
/** About a difference of a count on another day, in quantity, as a test count's own. */
export const DecideComparisonResultSchema = z
    .object({
        outcome: z.enum(COMPARISON_FOUND),
        rank: z.number().int().min(1).max(RESULTS_LISTED_MAX),
        after: z.number().int().min(0),
        code: z.enum(COMPARISON_DECISION_CODES),
        explained: typedNumber.nullable().default(null),
        note: plainText(DECISION_NOTE_MAX),
        commandKey,
    })
    .strict()
    .refine(({ code, explained }) => (code === 'ERROR') === (explained === null), { path: ['explained'] });
/** About a margin exception: of how much of its shortfall is no misstatement, and why (owner decision, 1 January 2027). */
export const DecideMarginResultSchema = z
    .object({
        outcome: z.enum(MARGIN_FOUND),
        rank: z.number().int().min(1).max(RESULTS_LISTED_MAX),
        after: z.number().int().min(0),
        code: z.enum(MARGIN_DECISION_CODES),
        explained: typedNumber.nullable().default(null),
        note: plainText(DECISION_NOTE_MAX),
        commandKey,
    })
    .strict()
    .refine(({ code, explained }) => (code === 'ERROR') === (explained === null), { path: ['explained'] });
export type DecideMarginResultInput = z.infer<typeof DecideMarginResultSchema>;
export type DecideInventoryResultInput = z.infer<typeof DecideInventoryResultSchema>;
export type DecideAgeingResultInput = z.infer<typeof DecideAgeingResultSchema>;
export type DecideComparisonResultInput = z.infer<typeof DecideComparisonResultSchema>;

// ─── A cut-off test (7e part 2) ───

export const CutoffTestsQuerySchema = z.object({ auditId: id }).strict();
export type CutoffTestsQuery = z.infer<typeof CutoffTestsQuerySchema>;

export const MakeCutoffTestSchema = z
    .object({
        auditId: id,
        /** The file of movements. */
        datasetId: id,
        /** The last day of the period. */
        periodEndOn: calendarDay,
        daysBefore: z.number().int().min(1).max(366).default(CUTOFF_DAYS_PROPOSED),
        daysAfter: z.number().int().min(1).max(366).default(CUTOFF_DAYS_PROPOSED),
        /** A count whose day the window may reach, and whose last documents are looked for. */
        countId: id.nullable().default(null),
        commandKey,
    })
    .strict();
export type MakeCutoffTestInput = z.infer<typeof MakeCutoffTestSchema>;

export const CutoffDocumentsQuerySchema = z
    .object({
        /** Where the last page ended, as the server gave it. */
        after: z.string().max(400).optional(),
    })
    .strict();
export type CutoffDocumentsQuery = z.infer<typeof CutoffDocumentsQuerySchema>;

export const CutoffNumberQuerySchema = z.object({ docNo: plainText(CUTOFF_DOC_NO_MAX, 1), flow: z.enum(CUTOFF_FLOWS) }).strict();
export type CutoffNumberQuery = z.infer<typeof CutoffNumberQuerySchema>;

export const RecordCutoffCheckSchema = z
    .object({
        docNo: plainText(CUTOFF_DOC_NO_MAX, 1),
        flow: z.enum(CUTOFF_FLOWS),
        /** The day the file booked it on; null for a document in no line of the file. */
        bookedOn: calendarDay.nullable(),
        /** The day the goods were received or shipped, read from the paper. */
        movedOn: calendarDay.nullable(),
        notProduced: z.boolean().default(false),
        /** These may be several documents under one number. */
        severalDocuments: z.boolean().default(false),
        /** The part on the wrong side, or what a document nobody booked is worth. Null: the whole. */
        wrongValue: typedNumber.nullable().default(null),
        note: plainText(CUTOFF_NOTE_MAX).nullable().default(null),
        /** How many checks of this document were read: 0 when none. */
        after: z.number().int().min(0),
        commandKey,
    })
    .strict()
    .refine(({ movedOn, notProduced }) => notProduced === (movedOn === null), { message: 'Give the day the goods moved, or say that the paper was not produced.' });
export type RecordCutoffCheckInput = z.infer<typeof RecordCutoffCheckSchema>;

// ─── A finding or a request from inventory exceptions (7f) ─────────────────

const followUpText = {
    kind: z.enum(FOLLOW_UP_KINDS),
    title: plainText(FOLLOW_UP_TITLE_MAX, 1),
    description: plainText(FOLLOW_UP_TEXT_MAX),
    /** Of a finding: chosen by the auditor, never proposed. */
    severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).nullable().default(null),
    type: z.enum(['NONCONFORMITY', 'OBSERVATION', 'OPPORTUNITY']).default('OBSERVATION'),
    commandKey,
};
const followUpRows = <T extends z.ZodTypeAny>(row: T) => z.array(row).min(1).max(FOLLOW_UPS_PER_ACT);

/** Raise up to 50 exceptions of one count, one calculation, one stock list or one cut-off test, or one balance, as one finding or one request. */
export const RaiseInventoryFollowUpSchema = z
    .discriminatedUnion('source', [
        z.object({ source: z.literal('COUNT_LINE'), countId: id, lineIds: followUpRows(id), ...followUpText }).strict(),
        z.object({ source: z.literal('RESULT'), runId: id, rows: followUpRows(z.object({ outcome: plainText(40, 1), rank: z.number().int().min(1) }).strict()), ...followUpText }).strict(),
        z.object({ source: z.literal('ITEM'), datasetId: id, codes: followUpRows(plainText(200, 1)), ...followUpText }).strict(),
        // One balance an act: a difference to the accounts is one matter.
        z.object({ source: z.literal('LEDGER'), balanceId: id, ...followUpText }).strict(),
        z.object({
            source: z.literal('CUTOFF'),
            testId: id,
            documents: followUpRows(z.object({ docNo: plainText(CUTOFF_DOC_NO_MAX, 1), flow: z.enum(CUTOFF_FLOWS), bookedOn: calendarDay.nullable() }).strict()),
            ...followUpText,
        }).strict(),
    ])
    .refine(({ kind, severity }) => kind !== 'FINDING' || severity !== null, { message: 'Choose how serious the finding is.', path: ['severity'] });
export type RaiseInventoryFollowUpInput = z.infer<typeof RaiseInventoryFollowUpSchema>;

/** What was raised: of a finding, of a request, or every live one of an audit. */
export const InventoryFollowUpsQuerySchema = z.union([
    z.object({ findingId: id }).strict(),
    z.object({ requestId: id }).strict(),
    z.object({ auditId: id }).strict(),
]);
export type InventoryFollowUpsQuery = z.infer<typeof InventoryFollowUpsQuerySchema>;
