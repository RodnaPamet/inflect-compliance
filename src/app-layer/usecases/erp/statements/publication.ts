/**
 * The package a person files with the Registry Agency (Inflect Business
 * P18.3). It is a frozen list: the approved statements, what is attached, the
 * recorded signatures, the decision that adopted the statements and the right
 * of the person who files. Inflect sends nothing. A person signs and files it
 * in the agency's portal and records its number here; until then the package
 * may be withdrawn and made again.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { ATTACHED_COMPONENTS, type AttachedComponent, type ProfileComponent } from '@/lib/erp/statements/profile';
import {
    attachmentProblem, manifestComponents, PUBLICATION_APPLICATION, PUBLICATION_CONTRACT, PUBLICATION_PACKAGES_MAX, PUBLICATION_ROUTES, publicationFactsOf, type Attachment, type EvidenceRef,
    type PublicationManifest, type PublicationRoute,
} from '@/lib/erp/statements/publication';
import { ERP_PUBLICATION_ACTIVE } from '@/lib/erp/statements/publication-brake';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId } from '../policy';
import { asJson, cleanTaxRef, lockTaxBook, oneOf, readTaxBook, sofiaDay } from '../tax-support';
import { readStatementSetInTx, statementContentHash } from './sets';
import { assertSignable, readSignaturesInTx, signersOfSetInTx } from './signatures';
import { cleanFiscalYear } from './source';
import { asStored, cleanEvidence, cleanPastDay } from './support';
import { assertErpEffectsOpenInTx } from '../cutover/authority';
import { readActivityStandingInTx } from '../year-end/activity-standing';

export const PUBLICATION_WITHDRAW_CODES = ['ATTACHMENT_WRONG', 'STATEMENTS_CORRECTED', 'REFUSED_BY_REGISTRY', 'OTHER'] as const;
export type PublicationWithdrawCode = (typeof PUBLICATION_WITHDRAW_CODES)[number];

const packageSelect = {
    id: true, bookId: true, fiscalYear: true, setId: true, packageNo: true, manifestJson: true, manifestHash: true, packageStatus: true, preparedByUserId: true,
    externalReference: true, filedOn: true, filedByUserId: true, closedCode: true, closedByUserId: true, closedAt: true, commandHash: true, version: true, createdAt: true,
    statementSet: { select: { setStatus: true, correctionRequiredAt: true } },
} as const satisfies Prisma.ErpPublicationPackageSelect;
type PackageRow = Prisma.ErpPublicationPackageGetPayload<{ select: typeof packageSelect }>;

export function publicationPackageView(row: PackageRow) {
    const { commandHash: _commandHash, manifestJson, statementSet, ...rest } = row;
    return {
        ...rest,
        // The statements it holds are no longer the approved ones, or need a correction: a person sees it before filing.
        outdated: statementSet.setStatus !== 'APPROVED' || statementSet.correctionRequiredAt !== null,
        filedOn: row.filedOn ? dateAsDay(row.filedOn) : null, manifest: manifestJson as unknown as PublicationManifest,
        integrity: contentHashOf(manifestJson) === row.manifestHash ? 'VERIFIED' as const : 'ALTERED' as const,
    };
}
export type ErpPublicationPackageView = ReturnType<typeof publicationPackageView>;

async function readPackageInTx(db: PrismaTx, ctx: RequestContext, bookId: string, packageId: string): Promise<PackageRow> {
    if (!isErpRecordId(bookId) || !isErpRecordId(packageId)) throw notFound('Publication package not found.');
    const row = await db.erpPublicationPackage.findFirst({ where: { id: packageId, bookId, tenantId: ctx.tenantId }, select: packageSelect });
    if (!row) throw notFound('Publication package not found.');
    return row;
}

function audit(event: string, p: PackageRow, more: Record<string, unknown> = {}): AuditEventDetails {
    return {
        category: 'custom', event, bookId: p.bookId, fiscalYear: p.fiscalYear, setId: p.setId, packageNo: p.packageNo, packageStatus: p.packageStatus, manifestHash: p.manifestHash, ...more,
    };
}

export interface PrepareErpPublicationInput {
    readonly commandId: string;
    readonly setId: string;
    /** At the single entry point: made by the statistics institute, or attached. */
    readonly route?: PublicationRoute;
    readonly adoption: EvidenceRef & { readonly adoptedOn: string };
    readonly representative: EvidenceRef;
    readonly attachments: readonly Attachment[];
}

/** The route a year's package takes and the report it follows, or why it may not be prepared. */
async function routeInTx(db: PrismaTx, ctx: RequestContext, bookId: string, fiscalYear: number, asked: PublicationRoute | undefined): Promise<Pick<PublicationManifest, 'application' | 'route' | 'activityReport'>> {
    if (publicationFactsOf(fiscalYear)?.channel !== 'SINGLE_ENTRY_POINT') {
        if (asked) throw badRequest('The statements of this year have one way in.', { reason: 'ERP_FIELD_INVALID', field: 'route' });
        return { application: PUBLICATION_APPLICATION, route: null, activityReport: null };
    }
    if (!asked) throw badRequest('Say whether the statistics institute makes the statements or you attach them.', { reason: 'ERP_FIELD_INVALID', field: 'route' });
    const filed = await db.erpPublicationPackage.count({ where: { tenantId: ctx.tenantId, bookId, fiscalYear, packageStatus: 'FILED' } });
    if (filed >= PUBLICATION_PACKAGES_MAX) throw new ConflictError('The entry point takes two packages for a year, and both are filed.', { reason: 'ERP_PUBLICATION_LIMIT', fiscalYear });
    const report = await readActivityStandingInTx(db, ctx.tenantId, bookId, fiscalYear);
    if (asked === 'GENERATED_BY_NSI' && (!report || report.toCorrect)) {
        throw new ConflictError('The institute makes the statements from the activity report. File the report, or its correction, and record the number first.', { reason: report ? 'ERP_PUBLICATION_REPORT_TO_CORRECT' : 'ERP_PUBLICATION_REPORT_MISSING', fiscalYear });
    }
    return { application: null, route: asked, activityReport: report && { incomingNumber: report.incomingNumber, filedOn: report.filedOn } };
}

export async function prepareErpPublicationPackage(ctx: RequestContext, bookId: string, input: PrepareErpPublicationInput, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpStatementSet', input.setId);
    const commandId = assertErpCommandId(input.commandId);
    const adoption = { ...cleanEvidence(input.adoption, 'adoption'), adoptedOn: cleanPastDay(input.adoption.adoptedOn, 'adoption.adoptedOn', now) };
    const representative = cleanEvidence(input.representative, 'representative');
    const attachments = input.attachments.map((a) => ({ component: oneOf<AttachedComponent>(a.component, ATTACHED_COMPONENTS, 'attachments.component'), ...cleanEvidence(a, 'attachments') }));
    const route = input.route === undefined ? undefined : oneOf<PublicationRoute>(input.route, PUBLICATION_ROUTES, 'route');
    const commandHash = erpFingerprint({ by: ctx.userId, bookId, setId: input.setId, adoption, representative, attachments, ...(route ? { route } : {}) });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const earlier = await db.erpPublicationPackage.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: packageSelect });
        if (earlier) {
            if (earlier.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...publicationPackageView(earlier), replayed: true };
        }
        if (!ERP_PUBLICATION_ACTIVE) throw new ConflictError('Preparing publication packages is stopped for now.', { reason: 'ERP_PUBLICATION_PAUSED' });
        const set = await readStatementSetInTx(db, ctx, bookId, input.setId);
        assertSignable(set);
        if (statementContentHash(set) !== set.contentHash) {
            throw new ConflictError('The stored statements are not the ones that were approved. Do not use them.', { reason: 'ERP_STATEMENTS_ALTERED' });
        }
        cleanPastDay(adoption.adoptedOn, 'adoption.adoptedOn', now, sofiaDay(set.createdAt));
        const signatures = await readSignaturesInTx(db, ctx, set.id);
        const missing = (await signersOfSetInTx(db, ctx, set)).filter((r) => !signatures.some((s) => s.signerRole === r));
        if (missing.length > 0) throw new ConflictError('Record every required signature before preparing the publication.', { reason: 'ERP_PUBLICATION_UNSIGNED', missing });
        const profile = await db.erpReportingProfile.findFirstOrThrow({ where: { id: set.profileId, tenantId: ctx.tenantId }, select: { componentsJson: true } });
        const components = profile.componentsJson as unknown as ProfileComponent[];
        const problem = attachmentProblem(components, attachments, ATTACHED_COMPONENTS);
        if (problem) throw new ConflictError('Attach exactly the components the reporting profile asks for.', { reason: 'ERP_PUBLICATION_ATTACHMENTS', ...problem });
        const live = await db.erpPublicationPackage.findFirst({ where: { tenantId: ctx.tenantId, setId: set.id, packageStatus: { not: 'WITHDRAWN' } }, select: { id: true, packageStatus: true } });
        if (live) throw new ConflictError('These statements already have a publication package.', { reason: 'ERP_PUBLICATION_EXISTS', packageId: live.id, packageStatus: live.packageStatus });
        const way = await routeInTx(db, ctx, bookId, set.fiscalYear, route);
        const manifest: PublicationManifest = asStored({
            contract: PUBLICATION_CONTRACT, ...way, facts: publicationFactsOf(set.fiscalYear), entity: { label: book.entityLabel, taxpayerId: book.taxpayerId },
            fiscalYear: set.fiscalYear,
            statements: { setId: set.id, revision: set.revision, contentHash: set.contentHash, framework: set.framework, currency: set.currency, approvedAt: (set.approvedAt as Date).toISOString() },
            components: manifestComponents(components, attachments),
            signatures: signatures.map((s) => ({ signerRole: s.signerRole as PublicationManifest['signatures'][number]['signerRole'], signedOn: s.signedOn, evidenceReference: s.evidenceReference, sha256: s.evidenceSha256 })),
            adoption, representative,
        });
        const last = await db.erpPublicationPackage.findFirst({ where: { tenantId: ctx.tenantId, bookId, fiscalYear: set.fiscalYear }, orderBy: { packageNo: 'desc' }, select: { packageNo: true } });
        await assertErpEffectsOpenInTx(db, ctx, { bookId, domain: 'FILINGS', act: 'SEND' });
        const row = await db.erpPublicationPackage.create({
            data: {
                tenantId: ctx.tenantId, bookId, fiscalYear: set.fiscalYear, setId: set.id, packageNo: (last?.packageNo ?? 0) + 1, manifestJson: asJson(manifest),
                manifestHash: contentHashOf(manifest), preparedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: packageSelect,
        });
        await logEvent(db, ctx, { action: 'ERP_PUBLICATION_PACKAGE_PREPARED', entityType: 'ErpPublicationPackage', entityId: row.id, detailsJson: audit('erp_publication_package_prepared', row, { contentHash: set.contentHash }) });
        return { ...publicationPackageView(row), replayed: false };
    });
}

type PackageMove =
    | { readonly to: 'FILED'; readonly externalReference: string; readonly filedOn: string }
    | { readonly to: 'WITHDRAWN'; readonly closedCode: PublicationWithdrawCode };

function alreadyMoved(row: PackageRow, move: PackageMove, ctx: RequestContext): boolean {
    if (move.to === 'FILED') {
        return row.packageStatus === 'FILED' && row.filedByUserId === ctx.userId && row.externalReference === move.externalReference && row.filedOn !== null && dateAsDay(row.filedOn) === move.filedOn;
    }
    return row.packageStatus === 'WITHDRAWN' && row.closedByUserId === ctx.userId && row.closedCode === move.closedCode;
}

async function movePackage(ctx: RequestContext, bookId: string, packageId: string, expectedVersion: number, move: PackageMove, now: Date) {
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await readPackageInTx(db, ctx, bookId, packageId)).bookId);
        const row = await readPackageInTx(db, ctx, bookId, packageId);
        if (row.version === expectedVersion + 1 && alreadyMoved(row, move, ctx)) return { ...publicationPackageView(row), replayed: true };
        if (row.packageStatus !== 'PREPARED') throw new ConflictError('The publication package is already filed or withdrawn.', { reason: 'ERP_PUBLICATION_STATE', packageStatus: row.packageStatus });
        if (row.version !== expectedVersion) throw erpStaleVersion('publication package', publicationPackageView(row));
        if (move.to === 'FILED') cleanPastDay(move.filedOn, 'filedOn', now, sofiaDay(row.createdAt));
        await db.erpPublicationPackage.updateMany({
            where: { id: row.id, tenantId: ctx.tenantId, version: row.version },
            data: move.to === 'FILED'
                ? { packageStatus: 'FILED', externalReference: move.externalReference, filedOn: dayAsDate(move.filedOn), filedByUserId: ctx.userId, version: row.version + 1 }
                : { packageStatus: 'WITHDRAWN', closedCode: move.closedCode, closedByUserId: ctx.userId, closedAt: now, version: row.version + 1 },
        });
        const next = await readPackageInTx(db, ctx, bookId, packageId);
        await logEvent(db, ctx, {
            action: `ERP_PUBLICATION_PACKAGE_${move.to}`, entityType: 'ErpPublicationPackage', entityId: next.id,
            detailsJson: audit(`erp_publication_package_${move.to.toLowerCase()}`, next, move.to === 'FILED' ? { filedOn: move.filedOn } : { closedCode: move.closedCode }),
        });
        return { ...publicationPackageView(next), replayed: false };
    });
}

/** Records the number the agency gave when a person filed the package. */
export async function recordErpPublicationFiled(
    ctx: RequestContext, bookId: string, packageId: string, input: { readonly expectedVersion: number; readonly externalReference: string; readonly filedOn: string }, now = new Date(),
) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpPublicationPackage', packageId);
    const externalReference = cleanTaxRef(input.externalReference, 'externalReference');
    return movePackage(ctx, bookId, packageId, input.expectedVersion, { to: 'FILED', externalReference, filedOn: cleanPastDay(input.filedOn, 'filedOn', now) }, now);
}

export async function withdrawErpPublicationPackage(
    ctx: RequestContext, bookId: string, packageId: string, input: { readonly expectedVersion: number; readonly code: PublicationWithdrawCode }, now = new Date(),
) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpPublicationPackage', packageId);
    return movePackage(ctx, bookId, packageId, input.expectedVersion, { to: 'WITHDRAWN', closedCode: oneOf(input.code, PUBLICATION_WITHDRAW_CODES, 'code') }, now);
}

function affordances(ctx: RequestContext, row: PackageRow) {
    const open = isErpPerson(ctx) && row.packageStatus === 'PREPARED';
    return { recordFiled: open && holdsErpKey(ctx, 'filings_manage'), withdraw: open && holdsErpKey(ctx, 'accounting_manage') };
}

export async function getErpPublicationPackage(ctx: RequestContext, bookId: string, packageId: string) {
    await assertErp(ctx, 'view', 'ErpPublicationPackage', packageId);
    return runInTenantContext(ctx, async (db) => {
        const row = await readPackageInTx(db, ctx, bookId, packageId);
        return { ...publicationPackageView(row), can: affordances(ctx, row) };
    });
}

/** A book's packages, with where and by when each year is filed as far as it is known. */
export async function listErpPublicationPackages(ctx: RequestContext, bookId: string, query: { readonly fiscalYear?: number } = {}) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    const fiscalYear = query.fiscalYear === undefined ? undefined : cleanFiscalYear(query.fiscalYear);
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const rows = await db.erpPublicationPackage.findMany({
            where: { tenantId: ctx.tenantId, bookId, ...(fiscalYear !== undefined ? { fiscalYear } : {}) }, select: packageSelect, orderBy: [{ fiscalYear: 'desc' }, { packageNo: 'desc' }], take: 51,
        });
        return {
            items: rows.slice(0, 50).map((r) => ({ ...publicationPackageView(r), can: affordances(ctx, r) })), truncated: rows.length > 50,
            facts: fiscalYear === undefined ? null : publicationFactsOf(fiscalYear), active: ERP_PUBLICATION_ACTIVE,
            activityReport: fiscalYear === undefined ? null : await readActivityStandingInTx(db, ctx.tenantId, bookId, fiscalYear),
        };
    });
}
