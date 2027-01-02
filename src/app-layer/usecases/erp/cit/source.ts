/**
 * Everything a year's corporate tax is computed from, read in one transaction
 * (Inflect Business P19). The ledger is read only for a year whose months are
 * closed far enough that it still says what was frozen, and the sums are tied
 * to December's frozen result, so no figure rests on an open ledger. The hash
 * covers every input: a packet stands only while they all say the same.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import type { EventContent } from '@/lib/erp/assets/events';
import { disposalTax, type AssetLeft } from '@/lib/erp/cit/disposals';
import { dueLines } from '@/lib/erp/assets/register';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { citFinding, type CitBasis, type CitCloseFacts, type CitComputation, type CitContent, type CitFacts } from '@/lib/erp/cit/contract';
import { computeCit, type CitInput } from '@/lib/erp/cit/compute';
import type { CitProfile } from '@/lib/erp/cit/profile';
import { citYearFindings, type CitYearChecks } from '@/lib/erp/cit/findings';
import type { CitRuleset } from '@/lib/erp/cit/ruleset';
import { ERP_CLOSE_SOURCE_SYSTEM, ERP_CLOSING_TRANSFER_DOCUMENT } from '@/lib/erp/close/contract';
import type { FilingFinding } from '@/lib/erp/filing/contract';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { statedNoActivity, storedCitFacts } from '@/lib/erp/stored-json';
import { REGISTER_ASSETS_MAX, requireRegisterInTx } from '../assets/register';
import { readProvisionalCloseInTx } from '../close/snapshot';
import { readYearClosesInTx, type MonthClose } from '../close/year';
import { newestCitProfileInTx } from './profile';
import { readActivityStandingInTx } from '../year-end/activity-standing';

const ZERO = BigInt(0);
export const CIT_ENTRIES_MAX = 500;
const CARS_MAX = 100;
const INCOME_LINES = new Set(['PL.1', 'PL.2', 'PL.3', 'PL.4', 'PL.5']);
const TAX_LINES = new Set(['PL.17', 'PL.18']);
/** Deferred tax assets, and the provision deferred tax liabilities stand in. Tax owed to the budget is on neither. */
const DEFERRED_LINES = new Set(['BS.A.IV', 'BS.D.2']);
const DEPRECIATION_LINE = 'PL.14';
const FINANCIAL_LINE = 'PL.16';

export const citEntrySelect = {
    id: true, bookId: true, taxYear: true, entryKind: true, entryCode: true, amountMinor: true, usedMinor: true, occurredOn: true, proofRef: true, proofSha256: true,
    citExplanation: true, entryStatus: true, statedByUserId: true, removedByUserId: true, removedAt: true, version: true, createdAt: true,
} as const satisfies Prisma.ErpCitEntrySelect;
export type CitEntryRow = Prisma.ErpCitEntryGetPayload<{ select: typeof citEntrySelect }>;

export interface CitStanding {
    readonly basis: CitBasis | null;
    /** The months still in the way: of reading the year at all, or of it being final. Empty once it is locked. */
    readonly months: readonly string[];
    readonly closes: readonly MonthClose[];
}

/**
 * How far a year is closed. A month before the book's first period was never
 * kept here and counts as closed; an open month with nothing in it changes no
 * figure, but only a year whose months are all closed is final.
 */
export async function readCitStandingInTx(db: PrismaTx, tenantId: string, bookId: string, taxYear: number): Promise<CitStanding> {
    const closes = await readYearClosesInTx(db, tenantId, bookId, taxYear);
    const first = await db.erpFiscalPeriod.findFirst({ where: { tenantId, bookId }, orderBy: { startsOn: 'asc' }, select: { periodCode: true } });
    const startsHere = first !== null && closes.some((m) => m.periodCode === first.periodCode);
    const kept = closes.filter((m) => !(startsHere && m.periodStatus === 'NOT_OPENED' && m.periodCode < first.periodCode));
    const locked = (m: MonthClose) => m.periodStatus === 'CLOSED' && (m.closeStatus === 'LOCKED' || !m.hasPostings);
    const unlocked = kept.filter((m) => !locked(m));
    if (unlocked.length === 0) return { basis: 'LOCKED', months: [], closes };
    const frozen = (m: MonthClose) => m.periodStatus !== 'CLOSED' && m.closeStatus === 'PROVISIONAL' && m.current;
    const december = closes[11];
    const short = unlocked.filter((m) => !frozen(m) && (m.hasPostings || m === december));
    return short.length === 0 && frozen(december)
        ? { basis: 'PROVISIONAL', months: unlocked.map((m) => m.periodCode), closes }
        : { basis: null, months: short.length > 0 ? short.map((m) => m.periodCode) : [december.periodCode], closes };
}

/** The year read on whatever it is closed to, or a refusal naming the months to close. */
export async function requireCitYearSourceInTx(db: PrismaTx, ctx: RequestContext, bookId: string, taxYear: number, ruleset: CitRuleset): Promise<CitYearSource & CitStanding> {
    const standing = await readCitStandingInTx(db, ctx.tenantId, bookId, taxYear);
    const { basis } = standing;
    if (!basis) {
        throw new ConflictError('Close the months of the year first, and freeze December.', { reason: 'ERP_CIT_MONTHS_NOT_CLOSED', periodCodes: standing.months });
    }
    return { ...standing, ...await readCitYearSourceInTx(db, ctx, bookId, taxYear, ruleset, { ...standing, basis }) };
}

type Sums = ReadonlyMap<string, { readonly debit: bigint; readonly credit: bigint }>;

async function sums(db: PrismaTx, where: Prisma.ErpJournalLineWhereInput): Promise<Sums> {
    const groups = await db.erpJournalLine.groupBy({ by: ['accountId'], where, _sum: { debitMinor: true, creditMinor: true }, orderBy: { accountId: 'asc' } });
    return new Map(groups.map((g) => [g.accountId, { debit: BigInt(g._sum.debitMinor ?? 0), credit: BigInt(g._sum.creditMinor ?? 0) }]));
}

/**
 * A year's income and expense, with the close's own tax entries and the
 * closing transfer apart. Which statement line an account stands on is the
 * frozen month's answer (`lineOf`, by account code), never the chart's of
 * today: moving an account after the close must not move a closed year's tax.
 */
async function readResultInTx(db: PrismaTx, tenantId: string, bookId: string, taxYear: number, currency: string, lineOf: ReadonlyMap<string, string | null>) {
    const inYear = { gte: dayAsDate(`${taxYear}-01-01`), lte: dayAsDate(`${taxYear}-12-31`) };
    const codes = [...lineOf].filter(([, line]) => line?.startsWith('PL.') === true || DEFERRED_LINES.has(line ?? '')).map(([code]) => code);
    const held = codes.length === 0 ? [] : await db.erpAccount.findMany({
        where: { tenantId, bookId, code: { in: codes } }, select: { id: true, code: true }, orderBy: { code: 'asc' }, take: codes.length,
    });
    const of = (journal: Prisma.ErpJournalWhereInput): Promise<Sums> => sums(db, {
        tenantId, bookId, accountId: { in: held.map((a) => a.id) }, journal: { bookId, status: 'POSTED', currency, entryDate: inYear, ...journal },
    });
    // Either one taken back by hand leaves both sides out, as the frozen result does.
    const closeEntry = (documentType: string): Prisma.ErpJournalWhereInput => {
        const source = { is: { sourceSystem: ERP_CLOSE_SOURCE_SYSTEM, documentType } };
        return { OR: [{ source }, { reverses: { is: { source } } }] };
    };
    const all = await of({});
    const taxed = await of(closeEntry('CORPORATE_TAX'));
    const transferred = await of(closeEntry(ERP_CLOSING_TRANSFER_DOCUMENT));
    const opened = await of({ OR: [{ kind: 'OPENING' }, { reverses: { is: { kind: 'OPENING', entryDate: inYear } } }] });
    const net = (s: Sums, id: string) => { const x = s.get(id); return x ? x.credit - x.debit : ZERO; };
    const out = { incomeMinor: ZERO, netSalesMinor: ZERO, expenseMinor: ZERO, financialExpenseMinor: ZERO, depreciationMinor: ZERO, otherTaxMinor: ZERO, bookedTaxMinor: ZERO, deferredTaxMinor: ZERO, openedMinor: ZERO, resultMoved: false };
    for (const a of held) {
        const line = lineOf.get(a.code) ?? '';
        // The other side of a tax entry says which tax it is: deferred tax moves these accounts, current tax what is owed.
        if (DEFERRED_LINES.has(line)) { out.deferredTaxMinor += net(taxed, a.id); continue; }
        const own = net(all, a.id) - net(taxed, a.id) - net(transferred, a.id);
        out.bookedTaxMinor -= net(taxed, a.id);
        out.openedMinor += net(opened, a.id);
        if (TAX_LINES.has(line)) { out.otherTaxMinor -= own; continue; }
        if (own !== net(opened, a.id)) out.resultMoved = true;
        if (INCOME_LINES.has(line)) out.incomeMinor += own;
        else out.expenseMinor -= own;
        if (line === 'PL.1') out.netSalesMinor += own;
        if (line === DEPRECIATION_LINE) out.depreciationMinor -= own;
        if (line === FINANCIAL_LINE) out.financialExpenseMinor -= own;
    }
    out.bookedTaxMinor -= out.deferredTaxMinor;
    return out;
}

/** What the asset register says of a year: its charges, what left it, and what the rules ask a person to look at. */
async function readAssetsInTx(db: PrismaTx, tenantId: string, bookId: string, taxYear: number, ruleset: CitRuleset) {
    const [from, to] = [`${taxYear}-01`, `${taxYear}-12`];
    const assets = await requireRegisterInTx(db, tenantId, bookId, { throughPeriod: to, disposedSince: `${from}-01` });
    const posted = { tenantId, periodCode: { gte: from, lte: to }, run: { bookId, runStatus: 'POSTED' } } satisfies Prisma.ErpDepreciationLineWhereInput;
    const charged = await db.erpDepreciationLine.groupBy({ by: ['schedulePurpose'], where: posted, _sum: { amountMinor: true } });
    const chargeOf = (purpose: 'BOOK' | 'TAX') => BigInt(charged.find((c) => c.schedulePurpose === purpose)?._sum.amountMinor ?? 0);
    const events = await db.fixedAssetEvent.findMany({
        where: {
            tenantId, bookId, eventKind: { in: ['DISPOSAL', 'IMPAIRMENT'] }, eventStatus: 'APPROVED',
            effectiveOn: { gte: dayAsDate(`${from}-01`), lte: dayAsDate(`${to}-31`) },
        },
        select: { assetId: true, eventKind: true, effectiveOn: true, contentJson: true }, orderBy: [{ effectiveOn: 'asc' }, { id: 'asc' }], take: REGISTER_ASSETS_MAX + 1,
    });
    if (events.length > REGISTER_ASSETS_MAX) throw new ConflictError('This register is larger than one batch reads.', { reason: 'ERP_ASSET_REGISTER_TOO_LARGE' });
    let impaired = ZERO;
    const left: AssetLeft[] = [];
    for (const e of events) {
        const content = e.contentJson as unknown as EventContent;
        impaired += BigInt(content.impairmentMinor);
        if (content.disposal) left.push({ assetId: e.assetId, periodCode: dateAsDay(e.effectiveOn).slice(0, 7), disposal: content.disposal });
    }
    const numberOf = new Map(assets.map((a) => [a.id, a.assetNumber]));
    const charges = left.length === 0 ? [] : await db.erpDepreciationLine.groupBy({
        by: ['assetId', 'periodCode'], where: { ...posted, schedulePurpose: 'TAX', assetId: { in: left.map((l) => l.assetId) } }, _sum: { amountMinor: true }, orderBy: [{ assetId: 'asc' }, { periodCode: 'asc' }],
    });
    const gone = disposalTax(left, charges.map((l) => ({ assetId: l.assetId, periodCode: l.periodCode, amountMinor: BigInt(l._sum.amountMinor ?? 0) })));
    const due = new Map<number, bigint>();
    for (const l of dueLines(assets, to)) if (l.purpose === 'TAX') due.set(l.assetNumber, (due.get(l.assetNumber) ?? ZERO) + BigInt(l.amountMinor));
    const cars = await db.fixedAssetSchedule.findMany({
        where: { tenantId, schedulePurpose: 'TAX', taxCategory: 'V', annualRateBp: { gt: ruleset.cars.maxRateBp }, assetId: { in: assets.map((a) => a.id) } },
        select: { assetId: true, annualRateBp: true, taxRegime: true }, distinct: ['assetId'], orderBy: { assetId: 'asc' }, take: CARS_MAX,
    });
    const inService = new Map(assets.map((a) => [a.id, a.inServiceOn]));
    const rows: CitInput['assets'] = [
        { code: '7010', about: 'BOOK_DEPRECIATION', amountMinor: chargeOf('BOOK') }, { code: '7020', about: 'DISPOSALS_CARRYING', amountMinor: gone.carryingMinor },
        { code: '7030', about: 'IMPAIRMENTS', amountMinor: impaired }, { code: '8010', about: 'TAX_DEPRECIATION', amountMinor: chargeOf('TAX') - gone.movedMinor },
        { code: '8020', about: 'DISPOSALS_TAX_VALUE', amountMinor: gone.taxValueMinor },
    ];
    return {
        rows,
        registerDepreciationMinor: chargeOf('BOOK') + impaired,
        taxDue: [...due].map(([assetNumber, amountMinor]) => ({ assetNumber, amountMinor })),
        chargedInDisposalMonth: gone.moved.map((m) => ({ assetNumber: numberOf.get(m.assetId) ?? 0, periodCode: m.periodCode, amountMinor: m.amountMinor })),
        taxPlanGoesOn: gone.goesOn.map((g) => ({ assetNumber: numberOf.get(g.assetId) ?? 0, amountMinor: g.amountMinor })),
        categoryV: cars.map((c) => ({ assetNumber: numberOf.get(c.assetId) ?? 0, annualRateBp: c.annualRateBp ?? 0, inServiceOn: inService.get(c.assetId) ?? '', electric: c.taxRegime === 'ELECTRIC_CAR' })),
    };
}

/** The euro of a leva amount at the fixed rate, half up. */
const inEuro = (leva: bigint) => (leva * BigInt(200_000) + BigInt(195_583)) / BigInt(391_166);

/** What the approved return of the year before left of each loss, in this year's currency; null when none was approved here. */
async function readPriorLossesInTx(db: PrismaTx, tenantId: string, bookId: string, taxYear: number, currency: string): Promise<CitYearChecks['priorLosses']> {
    const prior = await db.erpFilingPacket.findFirst({
        where: {
            tenantId, bookId, filingService: 'CIT_ANNUAL_RETURN', periodLabel: String(taxYear - 1), packetStatus: 'APPROVED',
            OR: [{ settledOutcome: null }, { settledOutcome: 'ACCEPTED' }],
        },
        orderBy: { revision: 'desc' }, select: { contentJson: true },
    });
    if (!prior) return null;
    const content = prior.contentJson as unknown as CitContent;
    return content.computation.losses.years.filter((y) => y.leftMinor !== '0').map((y) => {
        const left = BigInt(y.leftMinor);
        return { year: y.year, leftMinor: content.currency === 'BGN' && currency === 'EUR' ? inEuro(left) : left };
    });
}

export interface CitYearSource {
    readonly basis: CitBasis;
    readonly close: CitCloseFacts;
    readonly computation: CitComputation;
    readonly facts: CitFacts | null;
    /** The company's details for НАП's file: people and their numbers, so they never go into the figures. */
    readonly profile: CitProfile | null;
    /** The computation's own and what the closed year has to agree with. */
    readonly findings: readonly FilingFinding[];
    readonly sourceHash: string;
    readonly contributorUserIds: readonly string[];
}

export async function readCitFactsInTx(db: PrismaTx, tenantId: string, bookId: string, taxYear: number) {
    return db.erpCitYear.findFirst({
        where: { tenantId, bookId, taxYear }, select: { id: true, citFactsJson: true, statedByUserId: true, updatedByUserId: true, version: true, updatedAt: true },
    });
}

/** The entries that count, in the order a schedule lists them. */
async function readActiveEntriesInTx(db: PrismaTx, tenantId: string, bookId: string, taxYear: number) {
    return db.erpCitEntry.findMany({
        where: { tenantId, bookId, taxYear, entryStatus: 'ACTIVE' }, orderBy: [{ entryKind: 'asc' }, { entryCode: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], take: CIT_ENTRIES_MAX,
        select: { id: true, entryKind: true, entryCode: true, amountMinor: true, usedMinor: true, statedByUserId: true },
    });
}

/** Whoever took an entry out decided the figures as much as whoever put one in. */
async function readRemoversInTx(db: PrismaTx, tenantId: string, bookId: string, taxYear: number): Promise<string[]> {
    const rows = await db.erpCitEntry.findMany({
        where: { tenantId, bookId, taxYear, entryStatus: 'REMOVED', removedByUserId: { not: null } },
        select: { removedByUserId: true }, distinct: ['removedByUserId'], orderBy: { removedByUserId: 'asc' }, take: CIT_ENTRIES_MAX,
    });
    return rows.map((r) => r.removedByUserId).filter((id): id is string => id !== null);
}

/** Read and compute a year on the standing already established for it. */
export async function readCitYearSourceInTx(
    db: PrismaTx, ctx: RequestContext, bookId: string, taxYear: number, ruleset: CitRuleset, standing: CitStanding & { readonly basis: CitBasis },
): Promise<CitYearSource> {
    const { tenantId } = ctx;
    // The year's result stands in its last frozen month; a month closed without a run after it held nothing.
    const last = [...standing.closes].reverse().find((m) => m.runId !== null && m.frozenHash !== null);
    const snapshot = last ? await readProvisionalCloseInTx(db, tenantId, bookId, last.periodCode) : null;
    const lineOf = new Map((snapshot?.frozen.trialBalance ?? []).filter((b) => b.currency === ruleset.currency).map((b) => [b.accountCode, b.statementLine]));
    const result = await readResultInTx(db, tenantId, bookId, taxYear, ruleset.currency, lineOf);
    const assets = await readAssetsInTx(db, tenantId, bookId, taxYear, ruleset);
    const facts = await readCitFactsInTx(db, tenantId, bookId, taxYear);
    const entries = await readActiveEntriesInTx(db, tenantId, bookId, taxYear);
    const removers = await readRemoversInTx(db, tenantId, bookId, taxYear);
    const priorLosses = await readPriorLossesInTx(db, tenantId, bookId, taxYear, ruleset.currency);
    const statements = await db.erpStatementSet.findFirst({
        where: { tenantId, bookId, fiscalYear: taxYear, statementBasis: 'FINAL', setStatus: 'APPROVED' }, select: { id: true, contentHash: true, correctionRequiredAt: true },
    });
    const activityReport = await readActivityStandingInTx(db, tenantId, bookId, taxYear);
    const noActivity = statedNoActivity(facts?.citFactsJson) && !result.resultMoved;
    const details = await newestCitProfileInTx(db, tenantId, bookId);
    const frozen = last && snapshot
        ? { periodCode: last.periodCode, closeRunId: snapshot.runId, frozenHash: snapshot.frozenHash, resultBeforeTaxMinor: snapshot.frozen.resultBeforeTaxMinor } : null;

    const ofKind = (kind: string) => entries.filter((e) => e.entryKind === kind);
    const stated = (kind: string) => ofKind(kind).map((e) => ({ id: e.id, code: e.entryCode, amountMinor: BigInt(e.amountMinor) }));
    const computation = computeCit({
        ruleset, taxYear, incomeMinor: result.incomeMinor, netSalesMinor: result.netSalesMinor, expenseMinor: result.expenseMinor, resultMoved: result.resultMoved,
        financialExpenseMinor: result.financialExpenseMinor, assets: assets.rows, adjustments: stated('ADJUSTMENT'), advances: stated('ADVANCE'),
        losses: ofKind('LOSS').map((e) => ({ year: Number(e.entryCode), amountMinor: BigInt(e.amountMinor), usedMinor: BigInt(e.usedMinor ?? 0) })),
        expenseBases: ofKind('EXPENSE_TAX').map((e) => ({ id: e.id, kind: e.entryCode, amountMinor: BigInt(e.amountMinor), lessMinor: BigInt(e.usedMinor ?? 0) })),
        facts: storedCitFacts(facts?.citFactsJson),
    });
    const own = citYearFindings(ruleset, {
        basis: standing.basis, resultMinor: result.incomeMinor - result.expenseMinor - result.otherTaxMinor, frozenResultMinor: BigInt(frozen?.resultBeforeTaxMinor ?? '0'),
        taxDueMinor: BigInt(computation.taxDueMinor), bookedTaxMinor: result.bookedTaxMinor, deferredTaxMinor: result.deferredTaxMinor, otherTaxMinor: result.otherTaxMinor, openedMinor: result.openedMinor,
        ledgerDepreciationMinor: result.depreciationMinor, registerDepreciationMinor: assets.registerDepreciationMinor, taxDue: assets.taxDue,
        chargedInDisposalMonth: assets.chargedInDisposalMonth, taxPlanGoesOn: assets.taxPlanGoesOn, categoryV: assets.categoryV, statements: statements ? { toCorrect: statements.correctionRequiredAt !== null } : null,
        activityReport: activityReport ?? (noActivity ? 'NOT_OWED' : null), losses: computation.losses.years, priorLosses,
    });
    const refunded = storedCitFacts(facts?.citFactsJson)?.overpaidUse === 'REFUND' && computation.balanceMinor.startsWith('-');
    const aboutFile = standing.basis !== 'LOCKED' ? [] : !details?.profile ? [citFinding('CIT_PROFILE_MISSING')] : refunded && !details.profile.refund ? [citFinding('CIT_REFUND_ACCOUNT_MISSING')] : [];
    return {
        basis: standing.basis, computation, facts: storedCitFacts(facts?.citFactsJson), profile: details?.profile ?? null,
        findings: [...own, ...computation.findings, ...aboutFile],
        close: {
            basis: standing.basis, frozen, bookedTaxMinor: result.bookedTaxMinor.toString(), deferredTaxMinor: result.deferredTaxMinor.toString(),
            approvedStatements: statements?.contentHash ? { setId: statements.id, contentHash: statements.contentHash } : null,
            activityReport,
        },
        contributorUserIds: [...new Set([...(details ? [details.changedByUserId] : []), ...(facts ? [facts.statedByUserId, facts.updatedByUserId] : []), ...entries.map((e) => e.statedByUserId), ...removers])].sort(),
        sourceHash: contentHashOf(plain({
            taxYear, months: standing.closes.map((m) => [m.periodCode, m.periodStatus, m.closeStatus, m.frozenHash, m.hasPostings]), result, assets,
            facts: facts?.citFactsJson ?? null, entries: entries.map((e) => [e.id, e.entryKind, e.entryCode, e.amountMinor, e.usedMinor]), priorLosses,
            statements: statements ? [statements.id, statements.contentHash, statements.correctionRequiredAt !== null] : null, frozen, activityReport, profileRevision: details?.revision ?? null,
        })),
    };
}

/** The same value with its whole amounts as text, which is how they are hashed. */
function plain(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)));
}
