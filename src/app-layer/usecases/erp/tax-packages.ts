/**
 * VAT and VIES packages (Inflect Business P17.2, P17.3).
 *
 * A package is a period's return: the files' exact bytes, the figures behind
 * every box and the bridge to the ledger, frozen under one hash. It is
 * prepared by one person and approved by another. Nothing here sends
 * anything: an authorised person files it, and records НАП's answers in
 * `tax-filings.ts`. A changed document sends a draft back and never changes
 * a package already approved.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, internal, notFound } from '@/lib/errors/types';
import { ERP_BILL_TAX_SOURCE_SYSTEM, ERP_BILLS_SOURCE_SYSTEM } from '@/lib/erp/document-posting';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dayAsDate, periodBounds } from '@/lib/erp/books';
import { ERP_TAX_PACKAGES_ACTIVE } from '@/lib/erp/tax-brake';
import { BRIDGE_SIGNOFF_CODES, type LedgerVatFact, type VatBridge } from '@/lib/erp/vat/bridge';
import { taxDeadline } from '@/lib/erp/vat/deadline';
import { contentHashOf, sha256Hex } from '@/lib/erp/vat/hash';
import { ERP_TAX_FILE_KINDS, type ErpTaxFileKind, type TaxFiler } from '@/lib/erp/vat/layouts';
import {
    buildPackage, DEFAULT_SETTLEMENT, packageInputHash,
    type PackageFinding, type PackageInput, type PackageManifest, type TaxPackageService,
} from '@/lib/erp/vat/package';
import { entriesOfBox, buildRegisters, type TaxSettlement } from '@/lib/erp/vat/registers';
import { RETURN_BOXES, type ReturnBoxes } from '@/lib/erp/vat/ruleset';
import {
    assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId, recordErpDenial,
} from './policy';
import { ERP_SALES_SOURCE_SYSTEM } from './sales-documents';
import {
    asJson, cleanPeriodCode, FROZEN_PACKAGE_STATUSES, invalidateDraftsInTx, lockTaxBook, oneOf, readTaxBook, rulesOfPeriod, sofiaDay,
} from './tax-support';
import { onePersonAllowedInTx } from './tax-approver';
import { TAX_ENTRY_SELECT, taxEntryFacts } from './tax-entries';
import { periodCountsInTx, TAX_SOURCES_MAX } from './tax-sources';
import { assertErpEffectsOpenInTx } from './cutover/authority';

export const ERP_TAX_SERVICES = ['VAT_RETURN', 'VIES_RETURN'] as const;
export const ERP_TAX_PACKAGE_STATUSES = [
    'DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'RECEIVED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'INVALIDATED',
] as const;
export const ERP_TAX_WITHDRAW_CODES = ['SOURCE_CORRECTION', 'WRONG_PERIOD', 'NOT_SUBMITTED', 'OTHER'] as const;
/** The versioned contract an approved packet is read under (P19). */
export const ERP_TAX_PACKET_CONTRACT = 'inflect-erp-vat-packet/1';

export const packageSelect = {
    id: true, bookId: true, taxService: true, periodCode: true, revision: true, currency: true, packageStatus: true, rulesetVersion: true, rulesetHash: true,
    inputHash: true, manifestHash: true, boxesJson: true, bridgeJson: true, findingsJson: true, blockerCount: true, warningCount: true, filerRevision: true,
    settlementJson: true, entryIds: true, sourceCutoffAt: true, preparedByUserId: true, submittedByUserId: true, submittedAt: true, approvedByUserId: true,
    approvedAlone: true, approvedAt: true, packetHash: true, amendsPackageId: true, amendmentBasis: true, incomingNumber: true, receivedAt: true, closedCode: true,
    closedByUserId: true, closedAt: true, commandHash: true, version: true, createdAt: true,
    files: { select: { id: true, fileKind: true, fileSha256: true, byteLength: true, recordCount: true }, orderBy: { fileKind: 'asc' } },
    signoffs: { select: { id: true, groupCode: true, differenceMinor: true, signoffCode: true, signoffNote: true, signedByUserId: true, createdAt: true }, orderBy: { groupCode: 'asc' } },
    events: {
        select: {
            id: true, eventKind: true, occurredAt: true, acquisition: true, incomingNumber: true, noticeSha256: true, rejectionCodes: true,
            correctionDueDay: true, recordedByUserId: true, createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
    },
} as const satisfies Prisma.ErpTaxPackageSelect;
export type PackageRow = Prisma.ErpTaxPackageGetPayload<{ select: typeof packageSelect }>;

export function taxPackageView(p: PackageRow) {
    const { boxesJson, bridgeJson, findingsJson, settlementJson, commandHash: _commandHash, ...rest } = p;
    return {
        ...rest, boxes: boxesJson as unknown as ReturnBoxes, bridge: bridgeJson as unknown as VatBridge,
        findings: findingsJson as unknown as PackageFinding[], settlement: settlementJson as unknown as TaxSettlement,
    };
}
export type ErpTaxPackageView = ReturnType<typeof taxPackageView>;

export async function readTaxPackageInTx(db: PrismaTx, ctx: RequestContext, packageId: string): Promise<PackageRow> {
    if (!isErpRecordId(packageId)) throw notFound('Tax package not found.');
    const row = await db.erpTaxPackage.findFirst({ where: { id: packageId, tenantId: ctx.tenantId }, select: packageSelect });
    if (!row) throw notFound('Tax package not found.');
    return row;
}

// ─── What a package is built from ─────────────────────────────────────────

const LEDGER_LINES_MAX = 50000;

/** Every posted amount on the VAT accounts in the period, by the document that posted it. */
async function ledgerFacts(db: PrismaTx, tenantId: string, bookId: string, fiscalPeriodId: string): Promise<LedgerVatFact[]> {
    const lines = await db.erpJournalLine.findMany({
        where: { tenantId, account: { controlKind: 'VAT' }, journal: { bookId, periodId: fiscalPeriodId, status: 'POSTED' } },
        select: { debitMinor: true, creditMinor: true, journalId: true }, take: LEDGER_LINES_MAX + 1,
    });
    if (lines.length > LEDGER_LINES_MAX) throw new ConflictError('The period has more VAT postings than one return reads.', { reason: 'ERP_TAX_TOO_MANY_POSTINGS' });
    const net = new Map<string, number>();
    for (const l of lines) net.set(l.journalId, (net.get(l.journalId) ?? 0) + Number(l.creditMinor) - Number(l.debitMinor));
    const journals = await db.erpJournal.findMany({
        where: { tenantId, id: { in: [...net.keys()] } }, orderBy: { number: 'asc' }, take: LEDGER_LINES_MAX,
        select: { id: true, number: true, reversesJournalId: true, source: { select: { sourceSystem: true, sourceId: true } } },
    });
    const reversedIds = journals.flatMap((j) => (j.reversesJournalId ? [j.reversesJournalId] : []));
    const reversed = new Map((await db.erpSourceEvent.findMany({
        where: { tenantId, journalId: { in: reversedIds } }, select: { journalId: true, sourceSystem: true, sourceId: true }, take: LEDGER_LINES_MAX,
    })).map((s) => [s.journalId, s]));
    return journals.map((j) => {
        const from = j.reversesJournalId ? reversed.get(j.reversesJournalId) : j.source;
        const kind = from?.sourceSystem === ERP_SALES_SOURCE_SYSTEM ? 'SALES_DOCUMENT' : from?.sourceSystem === ERP_BILLS_SOURCE_SYSTEM || from?.sourceSystem === ERP_BILL_TAX_SOURCE_SYSTEM ? 'SUPPLIER_BILL' : null;
        return {
            journalId: j.id, journalNumber: j.number, source: kind && from ? { kind, id: from.sourceId } : null, netMinor: net.get(j.id) ?? 0,
            ...(from?.sourceSystem === ERP_BILL_TAX_SOURCE_SYSTEM ? { toCost: true } : {}),
        } as LedgerVatFact;
    });
}

/** The book is registered for VAT on every day of the period, or a refusal naming why. */
async function assertRegistered(db: PrismaTx, tenantId: string, bookId: string, periodCode: string): Promise<void> {
    const { startsOn, endsOn } = periodBounds(periodCode);
    const policies = await db.erpAccountingPolicy.findMany({
        where: { tenantId, bookId, status: 'APPROVED', effectiveFrom: { lte: dayAsDate(endsOn) } },
        orderBy: { effectiveFrom: 'desc' }, take: 100, select: { effectiveFrom: true, vatStatus: true },
    });
    const start = dayAsDate(startsOn);
    const inForce = policies.filter((p, i) => p.effectiveFrom > start || policies.findIndex((q) => q.effectiveFrom <= start) === i);
    const registered = inForce.filter((p) => p.vatStatus === 'REGISTERED').length;
    if (registered === 0) throw new ConflictError('The book is not registered for VAT in this period.', { reason: 'ERP_TAX_NOT_REGISTERED' });
    if (registered < inForce.length || !inForce.some((p) => p.effectiveFrom <= start)) {
        throw new ConflictError('The registration begins or ends inside this period. An accountant prepares such a return.', { reason: 'ERP_TAX_PARTIAL_REGISTRATION' });
    }
}

/** Everything the period's return is made of, read in one transaction. */
export async function readPackageInputInTx(
    db: PrismaTx, ctx: RequestContext, bookId: string, service: TaxPackageService, periodCode: string, settlement: TaxSettlement,
): Promise<PackageInput> {
    const tenantId = ctx.tenantId;
    const book = await readTaxBook(db, ctx, bookId);
    const { ruleset } = rulesOfPeriod(periodCode);
    const fiscal = await db.erpFiscalPeriod.findFirst({ where: { tenantId, bookId, periodCode }, select: { id: true, currency: true } });
    if (!fiscal) throw new ConflictError('The book has no such fiscal period.', { reason: 'ERP_TAX_PERIOD_MISSING' });
    await assertRegistered(db, tenantId, bookId, periodCode);
    const profile = await db.erpTaxFilerProfile.findFirst({ where: { tenantId, bookId }, orderBy: { revision: 'desc' }, select: { revision: true, taxFilerJson: true } });
    if (!profile) throw new ConflictError('Say who files the return first.', { reason: 'ERP_TAX_FILER_MISSING' });
    const filer = JSON.parse(profile.taxFilerJson) as TaxFiler;
    if (filer.vatNumber !== book.vatNumber) throw new ConflictError('The filer names an earlier VAT number. Save it again.', { reason: 'ERP_TAX_FILER_OUTDATED' });
    const rows = await db.erpTaxEntry.findMany({
        where: { tenantId, bookId, periodCode, entryStatus: 'INCLUDED' }, orderBy: { id: 'asc' }, take: TAX_SOURCES_MAX * 2 + 1, select: TAX_ENTRY_SELECT,
    });
    if (rows.length > TAX_SOURCES_MAX * 2) throw new ConflictError('This period has more documents than one return reads.', { reason: 'ERP_TAX_TOO_MANY_SOURCES', max: TAX_SOURCES_MAX });
    const ledger = await ledgerFacts(db, tenantId, bookId, fiscal.id);
    const here = new Set(rows.map((r) => `${r.sourceKind}:${r.sourceId}`));
    const elsewhereIds = ledger.flatMap((f) => (f.source && !here.has(`${f.source.kind}:${f.source.id}`) ? [f.source.id] : []));
    const elsewhere = await db.erpTaxEntry.findMany({
        where: { tenantId, bookId, entryStatus: 'INCLUDED', periodCode: { not: periodCode }, sourceId: { in: elsewhereIds } },
        orderBy: { id: 'asc' }, select: { sourceKind: true, sourceId: true }, take: TAX_SOURCES_MAX * 2,
    });
    const sameNumber = await db.erpTaxEntry.findMany({
        where: { tenantId, bookId, entryStatus: 'INCLUDED', periodCode: { not: periodCode }, documentNumber: { in: [...new Set(rows.map((r) => r.documentNumber))] } },
        orderBy: { id: 'asc' }, select: TAX_ENTRY_SELECT, take: TAX_SOURCES_MAX * 2,
    });
    const year = periodCode.slice(0, 4);
    const coefficient = await db.erpTaxCoefficient.findFirst({
        where: { tenantId, bookId, taxYear: Number(year) }, orderBy: { revision: 'desc' }, select: { coefficientBp: true },
    });
    const partial = await db.erpTaxEntry.findFirst({
        where: { tenantId, bookId, entryStatus: 'INCLUDED', periodCode: { gte: `${year}-01`, lte: periodCode }, linesJson: { array_contains: [{ deduction: 'PARTIAL' }] } },
        select: { id: true },
    });
    return {
        service, ruleset, bookId, periodCode, currency: fiscal.currency, filer, filerRevision: profile.revision,
        entries: rows.map(taxEntryFacts), counts: await periodCountsInTx(db, tenantId, bookId, periodCode), ledger,
        reportedElsewhere: elsewhere.map((e) => `${e.sourceKind}:${e.sourceId}`), sameNumberElsewhere: sameNumber.map(taxEntryFacts), coefficientBp: coefficient?.coefficientBp ?? null,
        yearHasPartialCredit: partial !== null, settlement,
    };
}

function cleanSettlement(input: { offsetMinor?: number; refundRoute?: string } | undefined): TaxSettlement {
    if (!input) return DEFAULT_SETTLEMENT;
    const offsetMinor = input.offsetMinor ?? 0;
    if (!Number.isSafeInteger(offsetMinor) || offsetMinor < 0 || offsetMinor > 2_000_000_000) throw badRequest('An amount is whole cents within the limit.', { reason: 'ERP_FIELD_INVALID', field: 'offsetMinor' });
    return { offsetMinor, refundRoute: oneOf(input.refundRoute ?? DEFAULT_SETTLEMENT.refundRoute, ['80', '81', '82'] as const, 'refundRoute') };
}

function assertPackagesActive(): void {
    if (!ERP_TAX_PACKAGES_ACTIVE) throw new ConflictError('Tax packages are paused. Everything already prepared stays readable.', { reason: 'ERP_TAX_PACKAGES_PAUSED' });
}

function auditDetails(event: string, p: PackageRow, more: Record<string, unknown> = {}): AuditEventDetails {
    return {
        category: 'custom', event, bookId: p.bookId, service: p.taxService, periodCode: p.periodCode, revision: p.revision, packageStatus: p.packageStatus,
        manifestHash: p.manifestHash, ...more,
    };
}

/** Whether a decided period may be prepared again, and which package the new one amends. */
async function amendmentOf(db: PrismaTx, ctx: RequestContext, bookId: string, service: TaxPackageService, periodCode: string) {
    const decided = await db.erpTaxPackage.findFirst({
        where: { tenantId: ctx.tenantId, bookId, taxService: service, periodCode, packageStatus: { in: ['ACCEPTED', 'REJECTED'] } },
        orderBy: { revision: 'desc' }, select: { id: true, packageStatus: true, approvedAt: true },
    });
    if (!decided) return { amendsPackageId: null, amendmentBasis: null };
    if (decided.packageStatus === 'REJECTED') return { amendsPackageId: decided.id, amendmentBasis: 'REJECTED_BY_AUTHORITY' };
    const corrections = await db.erpTaxEntry.findMany({
        where: {
            tenantId: ctx.tenantId, bookId, periodCode, entryStatus: { in: ['INCLUDED', 'EXCLUDED'] },
            correctionBasis: { in: ['REPLACE_BEFORE_DEADLINE', 'WRITTEN_NOTICE'] }, decidedAt: { gt: decided.approvedAt ?? new Date(0) },
        },
        select: { correctionBasis: true }, orderBy: { id: 'asc' }, take: 500,
    });
    if (corrections.length === 0) {
        throw new ConflictError('This period is accepted. It changes only after a second person decides a correction.', { reason: 'ERP_TAX_PERIOD_FILED' });
    }
    return {
        amendsPackageId: decided.id,
        amendmentBasis: corrections.some((c) => c.correctionBasis === 'WRITTEN_NOTICE') ? 'WRITTEN_NOTICE' : 'REPLACE_BEFORE_DEADLINE',
    };
}

/** Prepare a period's files. The same command answers the same package. */
export async function generateErpTaxPackage(
    ctx: RequestContext,
    input: { bookId: string; service: TaxPackageService; periodCode: string; settlement?: { offsetMinor?: number; refundRoute?: string }; commandId: string },
) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpTaxPackage', input.bookId);
    const commandId = assertErpCommandId(input.commandId);
    const commandHash = erpFingerprint({ ...input, by: ctx.userId });
    const service = oneOf(input.service, ERP_TAX_SERVICES, 'service');
    const periodCode = cleanPeriodCode(input.periodCode);
    const settlement = cleanSettlement(input.settlement);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const before = await db.erpTaxPackage.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: packageSelect });
        if (before) {
            if (before.commandHash !== commandHash) throw new ConflictError('This command id was used for another package.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...taxPackageView(before), replayed: true };
        }
        assertPackagesActive();
        const open = await db.erpTaxPackage.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, taxService: service, periodCode, packageStatus: { in: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'RECEIVED'] } },
            select: { id: true, packageStatus: true },
        });
        if (open) throw new ConflictError('This period already has a package under way.', { reason: 'ERP_TAX_PACKAGE_OPEN', packageId: open.id, packageStatus: open.packageStatus });
        const amendment = await amendmentOf(db, ctx, book.id, service, periodCode);
        const packageInput = await readPackageInputInTx(db, ctx, book.id, service, periodCode, settlement);
        const built = buildPackage(packageInput);
        if (service === 'VIES_RETURN' && (built.vies?.rows.length ?? 0) === 0 && !built.findings.some((f) => f.severity === 'BLOCKER')) {
            throw new ConflictError('No supply of this period belongs in a VIES statement, so none is due.', { reason: 'ERP_VIES_NOT_REQUIRED' });
        }
        const last = await db.erpTaxPackage.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, taxService: service, periodCode }, orderBy: { revision: 'desc' }, select: { revision: true },
        });
        const { hash } = rulesOfPeriod(periodCode);
        const created = await db.erpTaxPackage.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, taxService: service, periodCode, revision: (last?.revision ?? 0) + 1, currency: packageInput.currency,
                packageStatus: 'DRAFT', rulesetVersion: packageInput.ruleset.version, rulesetHash: hash, inputHash: built.inputHash, manifestHash: built.manifestHash,
                manifestJson: asJson(built.manifest), boxesJson: asJson(built.boxes), bridgeJson: asJson(built.bridge), findingsJson: asJson(built.findings),
                blockerCount: built.findings.filter((f) => f.severity === 'BLOCKER').length, warningCount: built.findings.filter((f) => f.severity === 'WARNING').length,
                filerRevision: packageInput.filerRevision, settlementJson: asJson(settlement), entryIds: packageInput.entries.map((e) => e.id),
                sourceCutoffAt: new Date(), preparedByUserId: ctx.userId as string, ...amendment, commandId, commandHash,
            },
            select: { id: true },
        });
        for (const file of built.files) {
            // guardrail-allow: n+1 — at most four files a package
            await db.erpTaxPackageFile.create({
                data: {
                    tenantId: ctx.tenantId, packageId: created.id, fileKind: file.kind, fileSha256: file.sha256, byteLength: file.bytes.length,
                    recordCount: file.recordCount, taxFileBase64: Buffer.from(file.bytes).toString('base64'),
                },
            });
        }
        const row = await readTaxPackageInTx(db, ctx, created.id);
        await logEvent(db, ctx, {
            action: 'ERP_TAX_PACKAGE_PREPARED', entityType: 'ErpTaxPackage', entityId: row.id,
            detailsJson: auditDetails('erp_tax_package_prepared', row, { blockerCount: row.blockerCount, amendsPackageId: row.amendsPackageId, amendmentBasis: row.amendmentBasis }),
        });
        return { ...taxPackageView(row), replayed: false };
    });
}

// ─── Sign-off, submission, approval ───────────────────────────────────────

/** Explain a difference between the ledger and the return. One signature per group. */
export async function signErpTaxDifference(
    ctx: RequestContext, packageId: string,
    input: { expectedVersion: number; groupCode: string; differenceMinor: number; signoffCode: string; explanation?: string },
) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpTaxPackage', packageId);
    const signoffNote = input.explanation ? sanitizePlainText(input.explanation).trim().slice(0, 500) : null;
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await readTaxPackageInTx(db, ctx, packageId)).bookId);
        const p = await readTaxPackageInTx(db, ctx, packageId);
        const group = (p.bridgeJson as unknown as VatBridge).groups.find((g) => g.code === input.groupCode);
        if (!group || group.code === 'MATCHED') throw badRequest('This is not a difference of the package.', { reason: 'ERP_FIELD_INVALID', field: 'groupCode' });
        const signoffCode = oneOf(input.signoffCode, BRIDGE_SIGNOFF_CODES[group.code], 'signoffCode');
        const before = p.signoffs.find((s) => s.groupCode === group.code);
        if (before) {
            if (before.signoffCode === signoffCode && before.signedByUserId === ctx.userId && before.signoffNote === signoffNote) return { ...taxPackageView(p), replayed: true };
            throw new ConflictError('This difference is already signed.', { reason: 'ERP_TAX_DIFFERENCE_SIGNED' });
        }
        if (p.packageStatus !== 'DRAFT') throw new ConflictError('Differences are signed on a draft.', { reason: 'ERP_TAX_PACKAGE_STATE' });
        if (p.version !== input.expectedVersion) throw erpStaleVersion('tax package', taxPackageView(p));
        if (group.differenceMinor !== input.differenceMinor) throw new ConflictError('The difference is another amount. Read the package again.', { reason: 'ERP_TAX_DIFFERENCE_CHANGED' });
        if (group.code === 'UNEXPLAINED' && (signoffNote?.length ?? 0) < 10) {
            throw badRequest('An unexplained difference needs a written explanation.', { reason: 'ERP_FIELD_INVALID', field: 'explanation' });
        }
        await db.erpTaxBridgeSignoff.create({
            data: { tenantId: ctx.tenantId, packageId: p.id, groupCode: group.code, differenceMinor: group.differenceMinor, signoffCode, signoffNote, signedByUserId: ctx.userId as string },
        });
        await logEvent(db, ctx, {
            action: 'ERP_TAX_DIFFERENCE_SIGNED', entityType: 'ErpTaxPackage', entityId: p.id,
            detailsJson: auditDetails('erp_tax_difference_signed', p, { groupCode: group.code, differenceMinor: group.differenceMinor, signoffCode }),
        });
        return { ...taxPackageView(await readTaxPackageInTx(db, ctx, p.id)), replayed: false };
    });
}

function unsignedGroups(p: PackageRow): string[] {
    const signed = new Set(p.signoffs.map((s) => s.groupCode));
    return (p.bridgeJson as unknown as VatBridge).needsSignoff.filter((code) => !signed.has(code));
}

/** Why a package may not go forward, or null. Asked at submission and again at approval. */
async function refusalToAdvance(db: PrismaTx, ctx: RequestContext, p: PackageRow, now: Date): Promise<ConflictError | null> {
    if (p.blockerCount > 0) return new ConflictError('The package has findings that stop it.', { reason: 'ERP_TAX_PACKAGE_BLOCKED', blockerCount: p.blockerCount });
    const unsigned = unsignedGroups(p);
    if (unsigned.length > 0) return new ConflictError('Every difference between the ledger and the return is signed first.', { reason: 'ERP_TAX_DIFFERENCE_UNSIGNED', groups: unsigned });
    const { ruleset, hash } = rulesOfPeriod(p.periodCode);
    const today = sofiaDay(now);
    if (today <= periodBounds(p.periodCode).endsOn) return new ConflictError('The period has not ended.', { reason: 'ERP_TAX_PERIOD_NOT_ENDED' });
    if (p.amendmentBasis === 'REPLACE_BEFORE_DEADLINE' && today > taxDeadline(ruleset, p.periodCode).dueDay) {
        return new ConflictError('The period\'s deadline has passed. Files are not replaced after it.', { reason: 'ERP_TAX_DEADLINE_PASSED' });
    }
    const review = await db.erpTaxRulesetReview.findFirst({
        where: { tenantId: ctx.tenantId, bookId: p.bookId, rulesetVersion: ruleset.version, rulesetHash: hash }, orderBy: { createdAt: 'desc' }, select: { reviewOutcome: true },
    });
    if (review?.reviewOutcome !== 'APPROVED' || p.rulesetHash !== hash) {
        return new ConflictError('An accountant approves these VAT rules first.', { reason: 'ERP_TAX_RULESET_NOT_APPROVED' });
    }
    return null;
}

/** Whether today's documents, decisions and postings still give this package. */
async function isCurrent(db: PrismaTx, ctx: RequestContext, p: PackageRow): Promise<boolean> {
    const input = await readPackageInputInTx(db, ctx, p.bookId, p.taxService as TaxPackageService, p.periodCode, p.settlementJson as unknown as TaxSettlement);
    return packageInputHash(input) === p.inputHash;
}

async function movePackage(db: PrismaTx, ctx: RequestContext, from: PackageRow, data: Prisma.ErpTaxPackageUncheckedUpdateManyInput): Promise<PackageRow> {
    const moved = await db.erpTaxPackage.updateMany({
        where: { id: from.id, tenantId: ctx.tenantId, version: from.version }, data: { ...data, version: from.version + 1 },
    });
    if (moved.count !== 1) throw erpStaleVersion('tax package', taxPackageView(from));
    return readTaxPackageInTx(db, ctx, from.id);
}
export { movePackage as moveTaxPackageInTx };

type Advance = { readonly kind: 'OK'; readonly row: PackageRow; readonly replayed: boolean } | { readonly kind: 'STALE' } | { readonly kind: 'SECOND_PERSON' };

/** Move a package forward, or invalidate it when what it was built from changed. */
async function advance(
    ctx: RequestContext, packageId: string, expectedVersion: number, now: Date,
    step: { from: string; to: string; replay: (p: PackageRow) => boolean; data: (p: PackageRow) => Prisma.ErpTaxPackageUncheckedUpdateManyInput; action: string; event: string; separate?: boolean },
) {
    const outcome = await runInTenantContext(ctx, async (db): Promise<Advance> => {
        await lockTaxBook(db, (await readTaxPackageInTx(db, ctx, packageId)).bookId);
        const p = await readTaxPackageInTx(db, ctx, packageId);
        if (p.packageStatus === step.to && p.version === expectedVersion + 1 && step.replay(p)) return { kind: 'OK', row: p, replayed: true };
        if (step.separate && workedOn(p, ctx.userId) && !(await onePersonAllowedInTx(db, ctx, p.bookId))) return { kind: 'SECOND_PERSON' };
        assertPackagesActive();
        if (p.packageStatus !== step.from) throw new ConflictError('The package is not at this step.', { reason: 'ERP_TAX_PACKAGE_STATE', packageStatus: p.packageStatus });
        if (p.version !== expectedVersion) throw erpStaleVersion('tax package', taxPackageView(p));
        if (!(await isCurrent(db, ctx, p))) {
            await invalidateDraftsInTx(db, ctx, p.bookId, { id: p.id }, now);
            return { kind: 'STALE' };
        }
        const refusal = await refusalToAdvance(db, ctx, p, now);
        if (refusal) throw refusal;
        if (step.to === 'APPROVED') await assertErpEffectsOpenInTx(db, ctx, { bookId: p.bookId, domain: 'FILINGS', act: 'ISSUE' });
        const row = await movePackage(db, ctx, p, { packageStatus: step.to, ...step.data(p) });
        await logEvent(db, ctx, { action: step.action, entityType: 'ErpTaxPackage', entityId: row.id, detailsJson: auditDetails(step.event, row, { packetHash: row.packetHash, approvedAlone: row.approvedAlone }) });
        return { kind: 'OK', row, replayed: false };
    });
    if (outcome.kind === 'SECOND_PERSON') {
        await recordErpDenial(ctx, 'ErpTaxPackage', packageId, 'ERP_TAX_SELF_APPROVAL');
        throw forbidden('Another person approves what you prepared or signed.', { reason: 'ERP_TAX_SELF_APPROVAL' });
    }
    // Thrown after the commit, so the package stays marked as out of date.
    if (outcome.kind === 'STALE') {
        throw new ConflictError('A document, a decision or a posting changed. Prepare the package again.', { reason: 'ERP_TAX_PACKAGE_SOURCE_CHANGED' });
    }
    return { ...taxPackageView(outcome.row), replayed: outcome.replayed };
}

export async function submitErpTaxPackage(ctx: RequestContext, packageId: string, input: { expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpTaxPackage', packageId);
    return advance(ctx, packageId, input.expectedVersion, now, {
        from: 'DRAFT', to: 'PENDING_APPROVAL', replay: (p) => p.submittedByUserId === ctx.userId,
        data: () => ({ submittedByUserId: ctx.userId, submittedAt: now }), action: 'ERP_TAX_PACKAGE_SUBMITTED', event: 'erp_tax_package_submitted',
    });
}

/** The approved packet's hash: the files, what they were built from and who explained each difference. */
export function packetHashOf(p: Pick<PackageRow, 'manifestHash' | 'inputHash' | 'bridgeJson' | 'signoffs'>): string {
    return contentHashOf({
        contract: ERP_TAX_PACKET_CONTRACT, manifestHash: p.manifestHash, inputHash: p.inputHash, bridge: p.bridgeJson,
        signoffs: p.signoffs.map((s) => ({ groupCode: s.groupCode, differenceMinor: s.differenceMinor, signoffCode: s.signoffCode, signoffNote: s.signoffNote, signedByUserId: s.signedByUserId })),
    });
}

/** Whether this person prepared the package, submitted it or signed a difference. */
function workedOn(p: PackageRow, userId: string | null | undefined): boolean {
    return !!userId && [p.preparedByUserId, p.submittedByUserId, ...p.signoffs.map((s) => s.signedByUserId)].includes(userId);
}

export async function approveErpTaxPackage(ctx: RequestContext, packageId: string, input: { expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpTaxPackage', packageId);
    return advance(ctx, packageId, input.expectedVersion, now, {
        from: 'PENDING_APPROVAL', to: 'APPROVED', separate: true, replay: (p) => p.approvedByUserId === ctx.userId,
        data: (p) => ({ approvedByUserId: ctx.userId, approvedAlone: workedOn(p, ctx.userId), approvedAt: now, packetHash: packetHashOf(p) }),
        action: 'ERP_TAX_PACKAGE_APPROVED', event: 'erp_tax_package_approved',
    });
}

/** Return a submitted package to its preparer, who prepares a new revision. */
export async function returnErpTaxPackage(ctx: RequestContext, packageId: string, input: { expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpTaxPackage', packageId);
    return closePackage(ctx, packageId, input.expectedVersion, 'RETURNED', now);
}

/** Withdraw a package that was not sent, or that nobody received. Its bytes stay. */
export async function withdrawErpTaxPackage(ctx: RequestContext, packageId: string, input: { expectedVersion: number; code: string }, now = new Date()) {
    const code = oneOf(input.code, ERP_TAX_WITHDRAW_CODES, 'code');
    await assertErpPerson(ctx, 'accounting_manage', 'ErpTaxPackage', packageId);
    return closePackage(ctx, packageId, input.expectedVersion, code, now);
}

async function closePackage(ctx: RequestContext, packageId: string, expectedVersion: number, closedCode: string, now: Date) {
    const status = await runInTenantContext(ctx, async (db) => (await readTaxPackageInTx(db, ctx, packageId)).packageStatus);
    if (status === 'APPROVED') await assertErpPerson(ctx, 'accounting_approve', 'ErpTaxPackage', packageId);
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await readTaxPackageInTx(db, ctx, packageId)).bookId);
        const p = await readTaxPackageInTx(db, ctx, packageId);
        if (p.packageStatus === 'WITHDRAWN' && p.closedCode === closedCode && p.closedByUserId === ctx.userId && p.version === expectedVersion + 1) {
            return { ...taxPackageView(p), replayed: true };
        }
        const allowed = closedCode === 'RETURNED' ? ['PENDING_APPROVAL'] : ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'];
        if (p.version !== expectedVersion) throw erpStaleVersion('tax package', taxPackageView(p));
        if (!allowed.includes(p.packageStatus)) throw new ConflictError('The package is not at this step.', { reason: 'ERP_TAX_PACKAGE_STATE', packageStatus: p.packageStatus });
        if (p.packageStatus === 'APPROVED') {
            // Approved since it was first read: the approver's right was not asked for.
            if (status !== 'APPROVED') throw erpStaleVersion('tax package', taxPackageView(p));
            const handed = await db.erpFilingObligation.findFirst({
                where: { tenantId: ctx.tenantId, bookId: p.bookId, service: p.taxService as TaxPackageService, periodLabel: p.periodCode, status: { in: p.amendsPackageId ? ['HANDED_OFF', 'FILED'] : ['HANDED_OFF'] } }, select: { id: true },
            });
            if (handed && closedCode !== 'NOT_SUBMITTED') {
                throw new ConflictError('The filing was handed off. Withdraw it only by stating that nothing was sent.', { reason: 'ERP_TAX_MAYBE_SUBMITTED' });
            }
        }
        const row = await movePackage(db, ctx, p, { packageStatus: 'WITHDRAWN', closedCode, closedByUserId: ctx.userId, closedAt: now });
        await logEvent(db, ctx, {
            action: 'ERP_TAX_PACKAGE_WITHDRAWN', entityType: 'ErpTaxPackage', entityId: row.id,
            detailsJson: auditDetails('erp_tax_package_withdrawn', row, { closedCode, from: p.packageStatus }),
        });
        return { ...taxPackageView(row), replayed: false };
    });
}

// ─── Reads ────────────────────────────────────────────────────────────────

function mayReadFiles(ctx: RequestContext): boolean {
    return isErpPerson(ctx) && (['accounting_manage', 'accounting_approve', 'filings_manage'] as const).some((k) => holdsErpKey(ctx, k));
}

export async function listErpTaxPackages(
    ctx: RequestContext, query: { bookId: string; service?: string; periodCode?: string; status?: string; cursor?: string; limit?: number },
) {
    await assertErp(ctx, 'view', 'ErpTaxPackage', query.bookId);
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, query.bookId);
        const rows = await db.erpTaxPackage.findMany({
            where: {
                tenantId: ctx.tenantId, bookId: book.id,
                ...(query.service ? { taxService: oneOf(query.service, ERP_TAX_SERVICES, 'service') } : {}),
                ...(query.periodCode ? { periodCode: cleanPeriodCode(query.periodCode) } : {}),
                ...(query.status ? { packageStatus: oneOf(query.status, ERP_TAX_PACKAGE_STATUSES, 'status') } : {}),
            },
            orderBy: [{ periodCode: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], take: take + 1,
            select: {
                id: true, bookId: true, taxService: true, periodCode: true, revision: true, currency: true, packageStatus: true, blockerCount: true, warningCount: true,
                boxesJson: true, amendsPackageId: true, amendmentBasis: true, incomingNumber: true, approvedAt: true, createdAt: true, version: true,
            },
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take).map(({ boxesJson, ...r }) => {
            const boxes = boxesJson as unknown as ReturnBoxes;
            return { ...r, payableMinor: boxes['50'], refundableMinor: boxes['60'], deadline: taxDeadline(rulesOfPeriod(r.periodCode).ruleset, r.periodCode) };
        });
        return { rows: page, nextCursor: rows.length > take ? page[page.length - 1].id : null, can: { prepare: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') && ERP_TAX_PACKAGES_ACTIVE } };
    });
}

export async function getErpTaxPackage(ctx: RequestContext, packageId: string) {
    await assertErp(ctx, 'view', 'ErpTaxPackage', packageId);
    return runInTenantContext(ctx, async (db) => {
        const p = await readTaxPackageInTx(db, ctx, packageId);
        const { ruleset } = rulesOfPeriod(p.periodCode);
        const draft = p.packageStatus === 'DRAFT' || p.packageStatus === 'PENDING_APPROVAL';
        const revisions = await db.erpTaxPackage.findMany({
            where: { tenantId: ctx.tenantId, bookId: p.bookId, taxService: p.taxService, periodCode: p.periodCode }, orderBy: { revision: 'desc' }, take: 50,
            select: { id: true, revision: true, packageStatus: true, amendmentBasis: true, incomingNumber: true, createdAt: true },
        });
        const own = workedOn(p, ctx.userId);
        const separate = own && !(await onePersonAllowedInTx(db, ctx, p.bookId));
        const manages = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');
        const approves = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve');
        const files = isErpPerson(ctx) && holdsErpKey(ctx, 'filings_manage');
        // Out of date when what it was built from changed, or can no longer be read.
        const current = draft ? await isCurrent(db, ctx, p).catch((e: unknown) => { if (e instanceof ConflictError) return false; throw e; }) : true;
        const filing = await db.erpFilingObligation.findFirst({
            where: { tenantId: ctx.tenantId, bookId: p.bookId, service: p.taxService as TaxPackageService, periodLabel: p.periodCode },
            select: { id: true, status: true, version: true },
        });
        // The answers to a package are recorded once its filing was handed off; an amendment follows one already filed.
        const handedOff = files && ['APPROVED', 'RECEIVED'].includes(p.packageStatus)
            && (filing?.status === 'HANDED_OFF' || (filing?.status === 'FILED' && p.amendsPackageId !== null));
        const { taxpayerId } = await db.erpBook.findFirstOrThrow({ where: { id: p.bookId, tenantId: ctx.tenantId }, select: { taxpayerId: true } });
        const ready = draft && ERP_TAX_PACKAGES_ACTIVE && current && (await refusalToAdvance(db, ctx, p, new Date())) === null;
        return {
            package: taxPackageView(p), own, revisions, current, filing, taxpayerId, unsigned: unsignedGroups(p), deadline: taxDeadline(ruleset, p.periodCode),
            can: {
                sign: manages && p.packageStatus === 'DRAFT', submit: manages && p.packageStatus === 'DRAFT' && ready,
                approve: approves && !separate && p.packageStatus === 'PENDING_APPROVAL' && ready, returnToPreparer: approves && p.packageStatus === 'PENDING_APPROVAL',
                withdraw: (manages && draft) || (manages && approves && p.packageStatus === 'APPROVED'),
                handOff: files && p.packageStatus === 'APPROVED' && (filing === null || filing.status === 'OPEN'),
                recordReceipt: handedOff && p.packageStatus === 'APPROVED', recordDecision: handedOff,
                downloadFiles: mayReadFiles(ctx),
            },
        };
    });
}

/** The entries behind one box of a package, from the entries it froze. */
export async function getErpTaxBox(ctx: RequestContext, packageId: string, box: string) {
    await assertErp(ctx, 'view', 'ErpTaxPackage', packageId);
    const code = oneOf(box, RETURN_BOXES.map((b) => b.box), 'box');
    return runInTenantContext(ctx, async (db) => {
        const p = await readTaxPackageInTx(db, ctx, packageId);
        const rows = await db.erpTaxEntry.findMany({
            where: { tenantId: ctx.tenantId, bookId: p.bookId, id: { in: p.entryIds } }, orderBy: { id: 'asc' }, take: TAX_SOURCES_MAX * 2, select: TAX_ENTRY_SELECT,
        });
        if (rows.length !== p.entryIds.length) throw internal('A package names an entry that is gone.');
        // An entry replaced since keeps its row, so the figures are still the package's own.
        const facts = rows.map(taxEntryFacts).map((e) => ({ ...e, periodCode: p.periodCode }));
        const registers = buildRegisters(rulesOfPeriod(p.periodCode).ruleset, facts);
        const byId = new Map(facts.map((e) => [e.id, e]));
        return {
            box: code, amountMinor: (p.boxesJson as unknown as ReturnBoxes)[code],
            rows: entriesOfBox(registers, code).map((row) => {
                const e = byId.get(row.entryId);
                return { ...row, documentNumber: e?.documentNumber ?? null, documentDay: e?.documentDay ?? null, counterpartyName: e?.counterparty.legalName ?? null };
            }),
        };
    });
}

/** One file's exact bytes, checked against the hash the package froze. */
export async function readErpTaxFile(ctx: RequestContext, packageId: string, fileKind: string): Promise<{ bytes: Buffer; fileName: string; sha256: string }> {
    await assertErp(ctx, 'view', 'ErpTaxPackage', packageId);
    if (!mayReadFiles(ctx)) {
        await recordErpDenial(ctx, 'ErpTaxPackage', packageId, 'ERP_TAX_FILES_RESTRICTED');
        throw forbidden('The files name a person\'s number. Only people who prepare, approve or file them read them.', { reason: 'ERP_TAX_FILES_RESTRICTED' });
    }
    const kind = oneOf(fileKind, ERP_TAX_FILE_KINDS as readonly ErpTaxFileKind[], 'fileKind');
    return runInTenantContext(ctx, async (db) => {
        const p = await readTaxPackageInTx(db, ctx, packageId);
        const file = await db.erpTaxPackageFile.findFirst({ where: { tenantId: ctx.tenantId, packageId: p.id, fileKind: kind }, select: { fileSha256: true, taxFileBase64: true } });
        const manifest = await db.erpTaxPackage.findFirst({ where: { id: p.id, tenantId: ctx.tenantId }, select: { manifestJson: true } });
        const named = (manifest?.manifestJson as unknown as PackageManifest | undefined)?.files.find((f) => f.kind === kind);
        if (!file || !named) throw notFound('Tax file not found.');
        const bytes = Buffer.from(file.taxFileBase64, 'base64');
        if (sha256Hex(bytes) !== file.fileSha256 || named.sha256 !== file.fileSha256) {
            throw new ConflictError('The stored file is not the one the package froze. Do not file it.', { reason: 'ERP_TAX_FILE_ALTERED' });
        }
        await assertErpEffectsOpenInTx(db, ctx, { bookId: p.bookId, domain: 'FILINGS', act: 'SEND' });
        await logEvent(db, ctx, {
            action: 'ERP_TAX_FILE_DOWNLOADED', entityType: 'ErpTaxPackage', entityId: p.id,
            detailsJson: auditDetails('erp_tax_file_downloaded', p, { fileKind: kind, fileSha256: file.fileSha256 }),
        });
        return { bytes, fileName: named.fileName, sha256: file.fileSha256 };
    });
}

/** The approved packet a filing channel reads (P19): what to send and what it was approved as. */
export async function getErpTaxPacket(ctx: RequestContext, packageId: string) {
    await assertErp(ctx, 'view', 'ErpTaxPackage', packageId);
    return runInTenantContext(ctx, async (db) => {
        const p = await readTaxPackageInTx(db, ctx, packageId);
        if (!(FROZEN_PACKAGE_STATUSES as readonly string[]).includes(p.packageStatus) || !p.packetHash) {
            throw new ConflictError('Only an approved package is a packet.', { reason: 'ERP_TAX_PACKAGE_STATE', packageStatus: p.packageStatus });
        }
        if (packetHashOf(p) !== p.packetHash) throw new ConflictError('The packet no longer matches what was approved. Do not file it.', { reason: 'ERP_TAX_PACKET_ALTERED' });
        return {
            contract: ERP_TAX_PACKET_CONTRACT, packageId: p.id, bookId: p.bookId, service: p.taxService, periodCode: p.periodCode, revision: p.revision,
            packageStatus: p.packageStatus, packetHash: p.packetHash, manifestHash: p.manifestHash, rulesetVersion: p.rulesetVersion, rulesetHash: p.rulesetHash,
            preparedByUserId: p.preparedByUserId, approvedByUserId: p.approvedByUserId, approvedAlone: p.approvedAlone, approvedAt: p.approvedAt,
            sourceCutoffAt: p.sourceCutoffAt,
            amendsPackageId: p.amendsPackageId, amendmentBasis: p.amendmentBasis, incomingNumber: p.incomingNumber,
            files: p.files.map((f) => ({ fileKind: f.fileKind, sha256: f.fileSha256, byteLength: f.byteLength, recordCount: f.recordCount })),
        };
    });
}
