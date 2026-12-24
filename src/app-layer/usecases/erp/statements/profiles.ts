/**
 * What a year's statements must hold (Inflect Business P18.3): the framework,
 * the company's size, whether an audit is required, and every component with
 * a named ground for each one left out. One person proposes it, another
 * approves it, and approving a newer one replaces the older.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import {
    ACTIVITY_STATUSES, ENTITY_SIZES, GROUP_POSITIONS, OMISSION_CODES, profileProblem, REPORTING_COMPONENTS, REPORTING_FRAMEWORKS, requiredSigners,
    type ActivityStatus, type EntitySize, type GroupPosition, type ProfileComponent, type ReportingFramework,
} from '@/lib/erp/statements/profile';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId, recordErpDenial } from '../policy';
import { asJson, cleanTaxRef, lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import { cleanFiscalYear } from './source';
import { approvedAloneInTx, oneClosePersonAllowedInTx } from '../close/approver';

export const YEAR_RECORD_REJECT_CODES = ['FACTS_WRONG', 'EVIDENCE_MISSING', 'OTHER'] as const;
export type YearRecordRejectCode = (typeof YEAR_RECORD_REJECT_CODES)[number];
export type YearRecordDecision = { readonly expectedVersion: number; readonly decision: 'APPROVE' } | { readonly expectedVersion: number; readonly decision: 'REJECT'; readonly code: YearRecordRejectCode };

const profileSelect = {
    id: true, bookId: true, fiscalYear: true, revision: true, framework: true, entitySize: true, auditRequired: true, activityStatus: true, groupPosition: true,
    componentsJson: true, evidenceReference: true, contentHash: true, profileStatus: true, preparedByUserId: true, decidedByUserId: true, approvedAlone: true, decidedAt: true,
    closedCode: true, commandHash: true, version: true, createdAt: true,
} as const satisfies Prisma.ErpReportingProfileSelect;
type ProfileRow = Prisma.ErpReportingProfileGetPayload<{ select: typeof profileSelect }>;

export function reportingProfileView(row: ProfileRow) {
    const { commandHash: _commandHash, componentsJson, ...rest } = row;
    return { ...rest, components: componentsJson as unknown as ProfileComponent[], requiredSigners: requiredSigners(row.auditRequired) };
}
export type ErpReportingProfileView = ReturnType<typeof reportingProfileView>;

async function readProfileInTx(db: PrismaTx, ctx: RequestContext, bookId: string, profileId: string): Promise<ProfileRow> {
    if (!isErpRecordId(bookId) || !isErpRecordId(profileId)) throw notFound('Reporting profile not found.');
    const row = await db.erpReportingProfile.findFirst({ where: { id: profileId, bookId, tenantId: ctx.tenantId }, select: profileSelect });
    if (!row) throw notFound('Reporting profile not found.');
    return row;
}

function audit(event: string, p: ProfileRow, more: Record<string, unknown> = {}): AuditEventDetails {
    return {
        category: 'custom', event, bookId: p.bookId, fiscalYear: p.fiscalYear, revision: p.revision, framework: p.framework, entitySize: p.entitySize,
        auditRequired: p.auditRequired, profileStatus: p.profileStatus, contentHash: p.contentHash, ...more,
    };
}

export interface ProposeErpReportingProfileInput {
    readonly commandId: string;
    readonly fiscalYear: number;
    readonly framework: ReportingFramework;
    readonly entitySize: EntitySize;
    readonly auditRequired: boolean;
    readonly activityStatus: ActivityStatus;
    readonly groupPosition: GroupPosition;
    readonly components: readonly ProfileComponent[];
    /** Where the facts above were checked: a file or a register reference. */
    readonly evidenceReference: string;
}

function cleanComponents(given: readonly ProfileComponent[]): ProfileComponent[] {
    const rows = given.map((c): ProfileComponent => ({
        component: oneOf(c.component, REPORTING_COMPONENTS, 'components.component'), included: c.included === true,
        ...(c.omissionCode !== undefined ? { omissionCode: oneOf(c.omissionCode, OMISSION_CODES, 'components.omissionCode') } : {}),
        ...(c.omissionBasis !== undefined ? { omissionBasis: cleanTaxRef(c.omissionBasis, 'components.omissionBasis') } : {}),
    }));
    return rows.sort((a, b) => REPORTING_COMPONENTS.indexOf(a.component) - REPORTING_COMPONENTS.indexOf(b.component));
}

function assertProfile(input: Pick<ProposeErpReportingProfileInput, 'entitySize' | 'auditRequired' | 'activityStatus'>, components: ProfileComponent[]): void {
    const found = profileProblem({ ...input, components });
    if (!found) return;
    const details = { reason: 'ERP_REPORTING_PROFILE_INVALID', problem: found.problem, component: found.component };
    if (found.problem === 'COMPONENTS_INCOMPLETE') throw badRequest('Name every component of the statements once.', details);
    if (found.problem === 'AUDIT_REPORT_NEEDED') throw badRequest('An audit is required, so the audit report cannot be left out.', details);
    if (found.problem === 'OMISSION_NOT_ALLOWED') throw badRequest('The company cannot leave this component out on this ground.', details);
    throw badRequest('Name the ground for each component left out, and none for the others.', details);
}

export async function proposeErpReportingProfile(ctx: RequestContext, bookId: string, input: ProposeErpReportingProfileInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const commandId = assertErpCommandId(input.commandId);
    const facts = {
        fiscalYear: cleanFiscalYear(input.fiscalYear), framework: oneOf(input.framework, REPORTING_FRAMEWORKS, 'framework'),
        entitySize: oneOf(input.entitySize, ENTITY_SIZES, 'entitySize'), auditRequired: input.auditRequired === true,
        activityStatus: oneOf(input.activityStatus, ACTIVITY_STATUSES, 'activityStatus'), groupPosition: oneOf(input.groupPosition, GROUP_POSITIONS, 'groupPosition'),
        evidenceReference: cleanTaxRef(input.evidenceReference, 'evidenceReference'),
    };
    const components = cleanComponents(input.components);
    assertProfile(facts, components);
    const commandHash = erpFingerprint({ by: ctx.userId, bookId, ...facts, components });
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const earlier = await db.erpReportingProfile.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: profileSelect });
        if (earlier) {
            if (earlier.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...reportingProfileView(earlier), replayed: true };
        }
        const last = await db.erpReportingProfile.findFirst({
            where: { tenantId: ctx.tenantId, bookId, fiscalYear: facts.fiscalYear }, orderBy: { revision: 'desc' }, select: { revision: true },
        });
        const revision = (last?.revision ?? 0) + 1;
        const row = await db.erpReportingProfile.create({
            data: {
                ...facts, tenantId: ctx.tenantId, bookId, revision, componentsJson: asJson(components), contentHash: contentHashOf({ bookId, revision, ...facts, components }),
                preparedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: profileSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_REPORTING_PROFILE_PROPOSED', entityType: 'ErpReportingProfile', entityId: row.id,
            detailsJson: audit('erp_reporting_profile_proposed', row, { omitted: components.filter((c) => !c.included).map((c) => `${c.component}:${c.omissionCode}`) }),
        });
        return { ...reportingProfileView(row), replayed: false };
    });
}

/** The approved profile leaves before the new one is approved: a year has one. */
async function supersedeApproved(db: PrismaTx, ctx: RequestContext, by: ProfileRow): Promise<string | null> {
    const old = await db.erpReportingProfile.findFirst({
        where: { tenantId: ctx.tenantId, bookId: by.bookId, fiscalYear: by.fiscalYear, profileStatus: 'APPROVED' }, select: { id: true, version: true },
    });
    if (!old) return null;
    await db.erpReportingProfile.updateMany({
        where: { id: old.id, tenantId: ctx.tenantId, version: old.version }, data: { profileStatus: 'SUPERSEDED', closedCode: 'REPLACED', version: old.version + 1 },
    });
    return old.id;
}

export async function decideErpReportingProfile(ctx: RequestContext, bookId: string, profileId: string, input: YearRecordDecision, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpReportingProfile', profileId);
    const decision = oneOf(input.decision, ['APPROVE', 'REJECT'] as const, 'decision');
    const closedCode = input.decision === 'REJECT' ? oneOf(input.code, YEAR_RECORD_REJECT_CODES, 'code') : null;
    const profileStatus = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    const outcome = await runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await readProfileInTx(db, ctx, bookId, profileId)).bookId);
        const row = await readProfileInTx(db, ctx, bookId, profileId);
        if (row.profileStatus === profileStatus && row.version === input.expectedVersion + 1 && row.decidedByUserId === ctx.userId && row.closedCode === closedCode) {
            return { row, replayed: true };
        }
        const alone = await approvedAloneInTx(db, ctx, bookId, row.preparedByUserId);
        if (alone === null) return null;
        const approvedAlone = alone && decision === 'APPROVE';
        if (row.profileStatus !== 'PROPOSED') throw new ConflictError('The reporting profile is already decided.', { reason: 'ERP_REPORTING_PROFILE_DECIDED', profileStatus: row.profileStatus });
        if (row.version !== input.expectedVersion) throw erpStaleVersion('reporting profile', reportingProfileView(row));
        const supersededId = decision === 'APPROVE' ? await supersedeApproved(db, ctx, row) : null;
        await db.erpReportingProfile.updateMany({
            where: { id: row.id, tenantId: ctx.tenantId, version: row.version },
            data: { profileStatus, decidedByUserId: ctx.userId, approvedAlone, decidedAt: now, closedCode, version: row.version + 1 },
        });
        const next = await readProfileInTx(db, ctx, bookId, profileId);
        await logEvent(db, ctx, {
            action: `ERP_REPORTING_PROFILE_${profileStatus}`, entityType: 'ErpReportingProfile', entityId: next.id,
            detailsJson: audit(`erp_reporting_profile_${profileStatus.toLowerCase()}`, next, { closedCode, supersededId, ...(decision === 'APPROVE' ? { approvedAlone } : {}) }),
        });
        return { row: next, replayed: false };
    });
    if (!outcome) {
        await recordErpDenial(ctx, 'ErpReportingProfile', profileId, 'ERP_REPORTING_PROFILE_SELF_APPROVAL');
        throw forbidden('Another person decides the reporting profile you proposed.', { reason: 'ERP_REPORTING_PROFILE_SELF_APPROVAL' });
    }
    return { ...reportingProfileView(outcome.row), replayed: outcome.replayed };
}

/** A year's profiles, the latest first. */
export async function listErpReportingProfiles(ctx: RequestContext, bookId: string, query: { readonly fiscalYear?: number } = {}) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const rows = await db.erpReportingProfile.findMany({
            where: { tenantId: ctx.tenantId, bookId, ...(query.fiscalYear !== undefined ? { fiscalYear: cleanFiscalYear(query.fiscalYear) } : {}) },
            select: profileSelect, orderBy: [{ fiscalYear: 'desc' }, { revision: 'desc' }], take: 101,
        });
        const decides = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve');
        const onePerson = await oneClosePersonAllowedInTx(db, ctx, bookId);
        return {
            items: rows.slice(0, 100).map((r) => ({ ...reportingProfileView(r), can: { decide: decides && r.profileStatus === 'PROPOSED' && (onePerson || r.preparedByUserId !== ctx.userId) } })),
            truncated: rows.length > 100, onePersonAllowed: onePerson, can: { propose: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') },
        };
    });
}
