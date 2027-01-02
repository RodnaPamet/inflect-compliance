/**
 * The employer's own payroll values from a month on (Inflect Business P23):
 * its activity, accident rate, insurance floors and supplements.
 *
 * One person proposes them and another decides, once. A proposal is never
 * edited: a wrong one is rejected and a new one proposed. The approved profile
 * that starts latest by a month is the one in force in it.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { minorAsText, parseAmountMinor } from '@/lib/erp/ledger';
import { proposedProfileProblems, rulesetForPeriod } from '@/lib/erp/payroll/rulesets';
import type { PayrollEmployerProfile } from '@/lib/erp/payroll/types';
import { assertErpCommandId, erpFingerprint, erpStaleVersion, isErpRecordId } from '../../policy';
import { refuseHr } from '../policy';
import { actorId, memberNamesInTx } from '../records';
import { asPayrollRefusal, assertPayrollApprove, assertPayrollPrepare, assertPayrollRead, lockPayrollInTx } from './gate';
import { invalidField, mayApprovePayroll, mayPreparePayroll, readPayrollBookInTx, requireMonth, requireOneOf, requireReference } from './setup';

/** More profiles than an employer proposes in many years; the newest are listed. */
const PROFILES_LISTED = 200;
const DECISIONS = ['APPROVED', 'REJECTED'] as const;

export type ProfileStatus = 'DRAFT' | 'APPROVED' | 'REJECTED';

export interface EmployerProfileInput {
    /** `YYYY-MM`: the first service month the values apply to. */
    readonly effectiveFrom: string;
    readonly economicActivityCode: string;
    /** Hundredths of a percent: 0.7% is 70. */
    readonly workAccidentBp: number;
    /** Decimal text in euro for a full month, by occupation group 1 to 9. */
    readonly occupationFloors: Readonly<Record<string, string>>;
    readonly overtimeBp: number;
    readonly holidayBp: number;
    /** Thousandths of a cent for one night hour. */
    readonly nightPerHourMilli: number;
    readonly sourceReference: string;
    readonly commandId: string;
}

export interface EmployerProfileView extends Omit<EmployerProfileInput, 'commandId'> {
    readonly id: string;
    readonly profileNumber: number;
    readonly status: ProfileStatus;
    readonly contentHash: string;
    readonly preparedByName: string | null;
    readonly preparedAt: string;
    readonly decidedByName: string | null;
    readonly decidedAt: string | null;
    readonly version: number;
    readonly can: { readonly decide: boolean };
}

export interface EmployerProfilesView {
    readonly bookId: string;
    /** Newest first. */
    readonly profiles: EmployerProfileView[];
    readonly can: { readonly propose: boolean };
}

type ProfileRow = Prisma.ErpPayrollEmployerProfileGetPayload<object>;

function floorsOf(json: Prisma.JsonValue): Record<string, number> {
    if (json === null || typeof json !== 'object' || Array.isArray(json)) throw internal('A payroll profile has no readable floors.');
    return Object.fromEntries(
        Object.entries(json).map(([group, minor]) => {
            if (typeof minor !== 'number') throw internal('A payroll profile has no readable floors.');
            return [group, minor];
        }),
    );
}

/** A stored profile as the calculation reads it. */
function profileValuesOf(row: ProfileRow): PayrollEmployerProfile {
    return {
        economicActivityCode: row.activityCode, workAccidentBp: row.workAccidentBp, occupationFloorsMinor: floorsOf(row.floorsJson),
        overtimeBp: row.overtimeBp, holidayBp: row.holidayBp, nightPerHourMilli: row.nightPerHourMilli,
    };
}

/** What `decideErpPayrollProfile` accepts from this person. */
const mayDecide = (ctx: RequestContext, bookOpen: boolean, row: ProfileRow): boolean =>
    bookOpen && mayApprovePayroll(ctx) && row.profileStatus === 'DRAFT' && row.preparedByUserId !== ctx.userId;

async function viewsInTx(db: PrismaTx, ctx: RequestContext, rows: readonly ProfileRow[], bookOpen: boolean): Promise<EmployerProfileView[]> {
    const names = await memberNamesInTx(db, ctx.tenantId, rows.flatMap((r) => [r.preparedByUserId, r.decidedByUserId]));
    return rows.map((r) => ({
        id: r.id, profileNumber: r.profileNumber, effectiveFrom: r.effectiveFrom, status: r.profileStatus,
        economicActivityCode: r.activityCode, workAccidentBp: r.workAccidentBp,
        occupationFloors: Object.fromEntries(Object.entries(floorsOf(r.floorsJson)).map(([group, minor]) => [group, minorAsText(minor)])),
        overtimeBp: r.overtimeBp, holidayBp: r.holidayBp, nightPerHourMilli: r.nightPerHourMilli, sourceReference: r.sourceReference,
        contentHash: r.contentHash, preparedByName: names.get(r.preparedByUserId) ?? null, preparedAt: r.preparedAt.toISOString(),
        decidedByName: r.decidedByUserId ? (names.get(r.decidedByUserId) ?? null) : null, decidedAt: r.decidedAt?.toISOString() ?? null,
        version: r.version, can: { decide: mayDecide(ctx, bookOpen, r) },
    }));
}

/** Every profile proposed for an employer, newest first. */
export async function listErpPayrollProfiles(ctx: RequestContext, bookId: string): Promise<EmployerProfilesView> {
    await assertPayrollRead(ctx, 'ErpPayrollEmployerProfile');
    return runInTenantReadContext(ctx, async (db) => {
        const book = await readPayrollBookInTx(db, ctx, bookId, false);
        const rows = await db.erpPayrollEmployerProfile.findMany({
            where: { tenantId: ctx.tenantId, bookId }, orderBy: { profileNumber: 'desc' }, take: PROFILES_LISTED,
        });
        return { bookId, profiles: await viewsInTx(db, ctx, rows, book.open), can: { propose: book.open && mayPreparePayroll(ctx) } };
    });
}

interface CheckedProfile {
    readonly effectiveFrom: string;
    readonly values: PayrollEmployerProfile;
    readonly sourceReference: string;
}

/** The values as typed, held to the rules of the month they start in. */
function checkProfile(input: EmployerProfileInput): CheckedProfile {
    const effectiveFrom = requireMonth(input.effectiveFrom, 'effectiveFrom');
    const ruleset = rulesetForPeriod(effectiveFrom);
    if (!ruleset) throw new ConflictError('There are no payroll rules for that month.', { reason: 'ERP_PAYROLL_NO_RULES', periodCode: effectiveFrom });
    const values: PayrollEmployerProfile = {
        economicActivityCode: sanitizePlainText(input.economicActivityCode).trim(),
        workAccidentBp: input.workAccidentBp,
        occupationFloorsMinor: Object.fromEntries(
            Object.entries(input.occupationFloors).map(([group, text]) => {
                const minor = parseAmountMinor(text);
                if (minor === null) throw badRequest('An amount is positive decimal text with at most two decimals.', invalidField(`occupationFloors.${group}`));
                return [group, minor];
            }),
        ),
        overtimeBp: input.overtimeBp,
        holidayBp: input.holidayBp,
        nightPerHourMilli: input.nightPerHourMilli,
    };
    if (values.economicActivityCode.length > 20) throw badRequest('An activity code has at most 20 characters.', invalidField('economicActivityCode'));
    // Ten times the pay for an hour is past any supplement; the database holds the same bound.
    if (values.overtimeBp > 100_000) throw badRequest('A supplement is at most ten times the hour.', invalidField('overtimeBp'));
    if (values.holidayBp > 100_000) throw badRequest('A supplement is at most ten times the hour.', invalidField('holidayBp'));
    if (values.nightPerHourMilli > 100_000_000) throw badRequest('A supplement is at most ten times the hour.', invalidField('nightPerHourMilli'));
    const problems = proposedProfileProblems(values, ruleset, effectiveFrom);
    if (problems.length > 0) {
        throw badRequest('Some values are outside the payroll rules of that month.', { reason: 'ERP_PAYROLL_PROFILE_PROBLEMS', problems, rulesetCode: ruleset.code });
    }
    return { effectiveFrom, values, sourceReference: requireReference(input.sourceReference, 'sourceReference') };
}

/** Propose the employer's values from a month on. Somebody else decides them. */
export async function proposeErpPayrollProfile(
    ctx: RequestContext, bookId: string, input: EmployerProfileInput,
): Promise<EmployerProfileView & { replayed: boolean }> {
    await assertPayrollPrepare(ctx, 'ErpPayrollEmployerProfile');
    const commandId = assertErpCommandId(input.commandId);
    const { effectiveFrom, values, sourceReference } = checkProfile(input);
    const contentHash = erpFingerprint({ effectiveFrom, values, sourceReference });
    return runInTenantContext(ctx, (db) =>
        asPayrollRefusal(async () => {
            await readPayrollBookInTx(db, ctx, bookId, true);
            await lockPayrollInTx(db, ctx.tenantId, bookId);
            const prior = await db.erpPayrollEmployerProfile.findFirst({ where: { tenantId: ctx.tenantId, commandId } });
            if (prior) {
                if (prior.bookId !== bookId || prior.contentHash !== contentHash || prior.preparedByUserId !== ctx.userId) {
                    throw new ConflictError('This command id was used for another change.', { reason: 'ERP_HR_COMMAND_REUSED' });
                }
                return { ...(await viewsInTx(db, ctx, [prior], true))[0], replayed: true };
            }
            const last = await db.erpPayrollEmployerProfile.findFirst({
                where: { tenantId: ctx.tenantId, bookId }, orderBy: { profileNumber: 'desc' }, select: { profileNumber: true },
            });
            const row = await db.erpPayrollEmployerProfile.create({
                data: {
                    tenantId: ctx.tenantId, bookId, profileNumber: (last?.profileNumber ?? 0) + 1, effectiveFrom,
                    activityCode: values.economicActivityCode, workAccidentBp: values.workAccidentBp, floorsJson: { ...values.occupationFloorsMinor },
                    overtimeBp: values.overtimeBp, holidayBp: values.holidayBp, nightPerHourMilli: values.nightPerHourMilli,
                    sourceReference, contentHash, preparedByUserId: actorId(ctx), commandId,
                },
            });
            await logEvent(db, ctx, {
                action: 'ERP_PAYROLL_PROFILE_PROPOSED', entityType: 'ErpPayrollEmployerProfile', entityId: row.id,
                detailsJson: { category: 'custom', event: 'erp_payroll_profile_proposed', bookId, profileNumber: row.profileNumber, effectiveFrom, contentHash },
            });
            return { ...(await viewsInTx(db, ctx, [row], true))[0], replayed: false };
        }),
    );
}

export interface ProfileDecisionInput {
    readonly expectedVersion: number;
    readonly decision: 'APPROVED' | 'REJECTED';
}

async function readProfile(db: PrismaTx, ctx: RequestContext, profileId: string): Promise<ProfileRow> {
    const row = isErpRecordId(profileId) ? await db.erpPayrollEmployerProfile.findFirst({ where: { id: profileId, tenantId: ctx.tenantId } }) : null;
    if (!row) throw notFound('Payroll profile not found.', { reason: 'ERP_HR_NOT_FOUND' });
    return row;
}

/** Approve or reject what somebody else proposed, once. */
export async function decideErpPayrollProfile(
    ctx: RequestContext, profileId: string, input: ProfileDecisionInput,
): Promise<EmployerProfileView & { replayed: boolean }> {
    await assertPayrollApprove(ctx, 'ErpPayrollEmployerProfile', profileId);
    const decision = requireOneOf(input.decision, DECISIONS, 'decision');
    const seen = await runInTenantReadContext(ctx, (db) => readProfile(db, ctx, profileId));
    // Outside the write, so the refusal's audit row stands on its own.
    if (seen.preparedByUserId === ctx.userId) await refuseHr(ctx, 'ErpPayrollEmployerProfile', profileId, 'ERP_PAYROLL_SELF_APPROVAL');
    return runInTenantContext(ctx, (db) =>
        asPayrollRefusal(async () => {
            await readPayrollBookInTx(db, ctx, seen.bookId, true);
            await lockPayrollInTx(db, ctx.tenantId, seen.bookId);
            const row = await readProfile(db, ctx, profileId);
            if (row.profileStatus === decision && row.version === input.expectedVersion + 1 && row.decidedByUserId === ctx.userId) {
                return { ...(await viewsInTx(db, ctx, [row], true))[0], replayed: true };
            }
            if (row.version !== input.expectedVersion || row.profileStatus !== 'DRAFT') {
                throw erpStaleVersion('payroll profile', (await viewsInTx(db, ctx, [row], true))[0]);
            }
            const decided = await db.erpPayrollEmployerProfile.update({
                where: { id: row.id, version: row.version },
                data: { profileStatus: decision, decidedByUserId: actorId(ctx), decidedAt: new Date(), version: { increment: 1 } },
            });
            await logEvent(db, ctx, {
                action: 'ERP_PAYROLL_PROFILE_DECIDED', entityType: 'ErpPayrollEmployerProfile', entityId: row.id,
                detailsJson: {
                    category: 'custom', event: 'erp_payroll_profile_decided', bookId: row.bookId, profileNumber: row.profileNumber,
                    decision, contentHash: row.contentHash,
                },
            });
            return { ...(await viewsInTx(db, ctx, [decided], true))[0], replayed: false };
        }),
    );
}

/** An approved profile as a run freezes it. */
export interface ProfileInForce {
    readonly id: string;
    readonly profileNumber: number;
    readonly effectiveFrom: string;
    readonly contentHash: string;
    readonly profile: PayrollEmployerProfile;
}

/** The employer's values of a service month: the approved profile that starts latest by then, or null. */
export async function profileInForceInTx(db: PrismaTx, tenantId: string, bookId: string, periodCode: string): Promise<ProfileInForce | null> {
    const row = await db.erpPayrollEmployerProfile.findFirst({
        where: { tenantId, bookId, profileStatus: 'APPROVED', effectiveFrom: { lte: periodCode } },
        orderBy: [{ effectiveFrom: 'desc' }, { profileNumber: 'desc' }],
    });
    return row && {
        id: row.id, profileNumber: row.profileNumber, effectiveFrom: row.effectiveFrom, contentHash: row.contentHash, profile: profileValuesOf(row),
    };
}
