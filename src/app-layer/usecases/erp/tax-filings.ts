/**
 * What НАП answered about a VAT or VIES package (Inflect Business P17.2).
 *
 * A receipt gives the incoming number and nothing more: the filing stays
 * open. Only a processing decision closes it. Both are typed by a person who
 * read them in the portal; nothing here contacts НАП.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dayAsDate, isCalendarDay, periodBounds } from '@/lib/erp/books';
import { buildPackage, type TaxPackageService } from '@/lib/erp/vat/package';
import { DEFAULT_SETTLEMENT } from '@/lib/erp/vat/registers';
import { rulesetForPeriod } from '@/lib/erp/vat/ruleset';
import { assertErpCommandId, assertErpPerson, erpFingerprint, erpStaleVersion } from './policy';
import { moveTaxPackageInTx, readPackageInputInTx, readTaxPackageInTx, taxPackageView, type PackageRow } from './tax-packages';
import { cleanTaxRef, FROZEN_PACKAGE_STATUSES, lockTaxBook, oneOf, sofiaDay } from './tax-support';

export const ERP_TAX_ACQUISITIONS = ['PORTAL', 'EMAIL_NOTICE', 'PAPER'] as const;
const SKEW_MS = 5 * 60 * 1000;

/** Whether a service's filing is closed by a package rather than by hand. */
export function isPackagedService(service: string): service is TaxPackageService {
    return service === 'VAT_RETURN' || service === 'VIES_RETURN';
}

/** A handoff sends an approved package, so there has to be one. */
export async function assertApprovedPackageInTx(db: PrismaTx, tenantId: string, bookId: string, service: TaxPackageService, periodCode: string): Promise<void> {
    const approved = await db.erpTaxPackage.findFirst({
        where: { tenantId, bookId, taxService: service, periodCode, packageStatus: 'APPROVED' }, select: { id: true },
    });
    if (!approved) throw new ConflictError('Approve the period\'s package before handing it off.', { reason: 'ERP_FILING_NEEDS_APPROVED_PACKAGE' });
}

/**
 * A return that is due is not waved away. A registered book files every month,
 * with no activity too; VIES is due when a supply of the period belongs in it,
 * and an undecided document may be one.
 */
export async function assertNotRequiredInTx(db: PrismaTx, ctx: RequestContext, bookId: string, service: TaxPackageService, periodCode: string): Promise<void> {
    const packaged = await db.erpTaxPackage.findFirst({
        where: { tenantId: ctx.tenantId, bookId, taxService: service, periodCode, packageStatus: { in: [...FROZEN_PACKAGE_STATUSES] } }, select: { id: true },
    });
    if (packaged) throw new ConflictError('A package was approved for this period.', { reason: 'ERP_FILING_REQUIRED' });
    const { endsOn } = periodBounds(periodCode);
    const registered = await db.erpAccountingPolicy.findFirst({
        where: { tenantId: ctx.tenantId, bookId, status: 'APPROVED', effectiveFrom: { lte: dayAsDate(endsOn) } }, orderBy: { effectiveFrom: 'desc' }, select: { vatStatus: true },
    });
    if (registered?.vatStatus !== 'REGISTERED') return;
    if (service === 'VAT_RETURN') throw new ConflictError('A book registered for VAT files a return every month, with no activity too.', { reason: 'ERP_FILING_REQUIRED' });
    if (!rulesetForPeriod(periodCode)) return;
    const built = buildPackage(await readPackageInputInTx(db, ctx, bookId, service, periodCode, DEFAULT_SETTLEMENT));
    if ((built.vies?.rows.length ?? 0) > 0 || built.findings.some((f) => f.severity === 'BLOCKER')) {
        throw new ConflictError('A document of this period belongs in VIES or is not decided yet.', { reason: 'ERP_FILING_REQUIRED' });
    }
}

function cleanMoment(value: string, p: PackageRow, now: Date): Date {
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) throw badRequest('Say when it happened.', { reason: 'ERP_FIELD_INVALID', field: 'occurredAt' });
    if (at.getTime() > now.getTime() + SKEW_MS || (p.approvedAt && at < p.approvedAt)) {
        throw new ConflictError('НАП answers after the package was approved, and not in the future.', { reason: 'ERP_TAX_EVENT_TIME' });
    }
    return at;
}

async function handedOffFiling(db: PrismaTx, ctx: RequestContext, p: PackageRow) {
    const filing = await db.erpFilingObligation.findFirst({
        where: { tenantId: ctx.tenantId, bookId: p.bookId, service: p.taxService as TaxPackageService, periodLabel: p.periodCode },
        select: { id: true, status: true, version: true },
    });
    // An amendment follows a filing already closed; its first package had one open.
    if (!filing || !(filing.status === 'HANDED_OFF' || (filing.status === 'FILED' && p.amendsPackageId !== null))) {
        throw new ConflictError('Hand the filing off first, in the filing register.', { reason: 'ERP_TAX_FILING_NOT_HANDED_OFF' });
    }
    return filing;
}

interface EventWrite {
    eventKind: 'RECEIPT' | 'ACCEPTED' | 'REJECTED';
    occurredAt: Date;
    acquisition: string;
    incomingNumber: string | null;
    noticeSha256: string | null;
    rejectionCodes: string[];
    correctionDueDay: Date | null;
    commandId: string;
    commandHash: string;
}

async function writeEvent(db: PrismaTx, ctx: RequestContext, p: PackageRow, e: EventWrite): Promise<void> {
    await db.erpTaxPackageEvent.create({ data: { tenantId: ctx.tenantId, packageId: p.id, recordedByUserId: ctx.userId as string, ...e } });
}

/** The answer this command gave before, or null for a new one. */
async function replayOf(db: PrismaTx, ctx: RequestContext, p: PackageRow, commandId: string, commandHash: string) {
    const before = await db.erpTaxPackageEvent.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { packageId: true, commandHash: true } });
    if (!before) return null;
    if (before.commandHash !== commandHash || before.packageId !== p.id) throw new ConflictError('This command id was used for another answer.', { reason: 'ERP_COMMAND_REUSED' });
    return { ...taxPackageView(p), replayed: true };
}

function cleanNoticeHash(value: string | undefined): string | null {
    if (!value) return null;
    if (!/^[0-9a-f]{64}$/.test(value)) throw badRequest('A notice\'s hash is 64 hexadecimal characters.', { reason: 'ERP_FIELD_INVALID', field: 'noticeSha256' });
    return value;
}

export interface ErpTaxReceiptInput {
    expectedVersion: number;
    incomingNumber: string;
    receivedAt: string;
    acquisition: string;
    noticeSha256?: string;
    commandId: string;
}

/** Record the incoming number. The filing stays open until НАП decides. */
export async function recordErpTaxReceipt(ctx: RequestContext, packageId: string, input: ErpTaxReceiptInput, now = new Date()) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpTaxPackage', packageId);
    const commandId = assertErpCommandId(input.commandId);
    const commandHash = erpFingerprint({ packageId, ...input, by: ctx.userId });
    const acquisition = oneOf(input.acquisition, ERP_TAX_ACQUISITIONS, 'acquisition');
    const incomingNumber = cleanTaxRef(input.incomingNumber, 'incomingNumber');
    const noticeSha256 = cleanNoticeHash(input.noticeSha256);
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await readTaxPackageInTx(db, ctx, packageId)).bookId);
        const p = await readTaxPackageInTx(db, ctx, packageId);
        const replay = await replayOf(db, ctx, p, commandId, commandHash);
        if (replay) return replay;
        if (p.packageStatus !== 'APPROVED') throw new ConflictError('Only an approved package is received.', { reason: 'ERP_TAX_PACKAGE_STATE', packageStatus: p.packageStatus });
        if (p.version !== input.expectedVersion) throw erpStaleVersion('tax package', taxPackageView(p));
        await handedOffFiling(db, ctx, p);
        const receivedAt = cleanMoment(input.receivedAt, p, now);
        // One number, one submission, in every book of the workspace.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-tax-incoming:${ctx.tenantId}:${incomingNumber}`);
        const same = { where: { tenantId: ctx.tenantId, incomingNumber }, select: { id: true } };
        // Corporate tax and SAF-T attempts take their numbers under this same lock (P19).
        const used = (await db.erpTaxPackage.findFirst(same)) ?? (await db.erpFilingAttempt.findFirst(same))
            // A filing with no package behind it holds the number a person typed.
            ?? (await db.erpFilingObligation.findFirst({ where: { tenantId: ctx.tenantId, filingReference: incomingNumber }, select: { id: true } }));
        if (used) throw new ConflictError('Another package has this incoming number.', { reason: 'ERP_TAX_INCOMING_NUMBER_USED' });
        await writeEvent(db, ctx, p, {
            eventKind: 'RECEIPT', occurredAt: receivedAt, acquisition, incomingNumber, noticeSha256, rejectionCodes: [], correctionDueDay: null, commandId, commandHash,
        });
        const row = await moveTaxPackageInTx(db, ctx, p, { packageStatus: 'RECEIVED', incomingNumber, receivedAt });
        await logEvent(db, ctx, {
            action: 'ERP_TAX_RECEIPT_RECORDED', entityType: 'ErpTaxPackage', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_tax_receipt_recorded', bookId: row.bookId, service: row.taxService, periodCode: row.periodCode, incomingNumber, acquisition },
        });
        return { ...taxPackageView(row), replayed: false };
    });
}

export interface ErpTaxProcessingInput {
    expectedVersion: number;
    outcome: 'ACCEPTED' | 'REJECTED';
    decidedAt: string;
    acquisition: string;
    noticeSha256?: string;
    /** НАП's own error codes. At least one for a rejection. */
    rejectionCodes?: string[];
    correctionDueDay?: string;
    commandId: string;
}

/** Record НАП's processing decision. An acceptance closes the filing; a rejection leaves it open. */
export async function recordErpTaxProcessingDecision(ctx: RequestContext, packageId: string, input: ErpTaxProcessingInput, now = new Date()) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpTaxPackage', packageId);
    const commandId = assertErpCommandId(input.commandId);
    const commandHash = erpFingerprint({ packageId, ...input, by: ctx.userId });
    const outcome = oneOf(input.outcome, ['ACCEPTED', 'REJECTED'] as const, 'outcome');
    const acquisition = oneOf(input.acquisition, ERP_TAX_ACQUISITIONS, 'acquisition');
    const noticeSha256 = cleanNoticeHash(input.noticeSha256);
    const rejectionCodes = [...new Set((input.rejectionCodes ?? []).map((c) => cleanTaxRef(c, 'rejectionCodes')))].sort();
    if (outcome === 'REJECTED' ? rejectionCodes.length === 0 || rejectionCodes.length > 50 : rejectionCodes.length > 0) {
        throw badRequest('A rejection names 1 to 50 error codes, and an acceptance none.', { reason: 'ERP_FIELD_INVALID', field: 'rejectionCodes' });
    }
    if (input.correctionDueDay && (outcome === 'ACCEPTED' || !isCalendarDay(input.correctionDueDay))) {
        throw badRequest('A correction deadline belongs to a rejection and is written YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'correctionDueDay' });
    }
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await readTaxPackageInTx(db, ctx, packageId)).bookId);
        const p = await readTaxPackageInTx(db, ctx, packageId);
        const replay = await replayOf(db, ctx, p, commandId, commandHash);
        if (replay) return replay;
        // The portal may refuse files at the door, before giving a number.
        const from = outcome === 'ACCEPTED' ? ['RECEIVED'] : ['APPROVED', 'RECEIVED'];
        if (!from.includes(p.packageStatus)) throw new ConflictError('Record the incoming number before the decision.', { reason: 'ERP_TAX_PACKAGE_STATE', packageStatus: p.packageStatus });
        if (p.version !== input.expectedVersion) throw erpStaleVersion('tax package', taxPackageView(p));
        const filing = await handedOffFiling(db, ctx, p);
        const occurredAt = cleanMoment(input.decidedAt, p, now);
        if (p.receivedAt && occurredAt < p.receivedAt) throw new ConflictError('A decision follows the receipt.', { reason: 'ERP_TAX_EVENT_TIME' });
        await writeEvent(db, ctx, p, {
            eventKind: outcome, occurredAt, acquisition, incomingNumber: p.incomingNumber, noticeSha256, rejectionCodes,
            correctionDueDay: input.correctionDueDay ? dayAsDate(input.correctionDueDay) : null, commandId, commandHash,
        });
        const row = await moveTaxPackageInTx(db, ctx, p, { packageStatus: outcome });
        if (outcome === 'ACCEPTED' && filing.status === 'HANDED_OFF') {
            const closed = await db.erpFilingObligation.updateMany({
                where: { id: filing.id, tenantId: ctx.tenantId, version: filing.version },
                data: {
                    status: 'FILED', filingReference: p.incomingNumber, filedOn: dayAsDate(sofiaDay(p.receivedAt as Date)),
                    recordedByUserId: ctx.userId, version: filing.version + 1,
                },
            });
            if (closed.count !== 1) throw notFound('Filing not found.');
            await logEvent(db, ctx, {
                action: 'ERP_FILING_FILED', entityType: 'ErpFilingObligation', entityId: filing.id,
                detailsJson: { category: 'custom', event: 'erp_filing_filed', service: row.taxService, packageId: row.id },
            });
        }
        await logEvent(db, ctx, {
            action: outcome === 'ACCEPTED' ? 'ERP_TAX_PACKAGE_ACCEPTED' : 'ERP_TAX_PACKAGE_REJECTED', entityType: 'ErpTaxPackage', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_tax_processing_decided', bookId: row.bookId, service: row.taxService, periodCode: row.periodCode,
                outcome, rejectionCodes, incomingNumber: row.incomingNumber, amendsPackageId: row.amendsPackageId,
            },
        });
        return { ...taxPackageView(row), replayed: false };
    });
}
