/**
 * Nobody changes their own employment (owner decision 2026-12-22): somebody
 * who manages employment still reads their own record, and a colleague
 * changes their contract, pay, hours, dates and register records.
 *
 * A record is one's own when HR linked the employment to one's account, or
 * when the HR directory holds that person under one's sign-in address, so an
 * employment nobody has linked yet is not a way round. This only ever takes
 * something away: what a person may do BECAUSE a record is theirs (their own
 * leave) reads the link alone.
 *
 * Asking for one's own leave is no change to the record; somebody else
 * decides it.
 */
import type { Prisma } from '@prisma/client';
import { runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { emailKey } from '@/lib/identity/email-key';
import { isErpRecordId } from '../policy';
import { openEmploymentWhere, refuseHr } from './policy';
import { actorId } from './records';
import { escapeLike } from '@/lib/db/like-text';

/** More employments, or directory rows under one address, than one person has. */
const OWN_TAKE = 50;

/** Every Employee the caller is, by a linked employment or by their address in the HR directory. */
export async function ownEmployeeIdsInTx(db: PrismaTx, ctx: RequestContext): Promise<ReadonlySet<string>> {
    const userId = actorId(ctx);
    // Restricted ones too: they still say which records are the caller's own.
    const linked = await db.erpEmployment.findMany({
        where: { tenantId: ctx.tenantId, accountUserId: userId },
        select: { employeeId: true },
        take: OWN_TAKE,
    });
    const own = new Set(linked.map((e) => e.employeeId));
    const member = await db.tenantMembership.findFirst({
        where: { tenantId: ctx.tenantId, userId },
        select: { user: { select: { email: true } } },
    });
    const address = emailKey(member?.user.email);
    if (address === null) return own;
    const listed = await db.employee.findMany({
        where: { tenantId: ctx.tenantId, workEmail: { equals: escapeLike(address), mode: 'insensitive' } },
        select: { id: true, workEmail: true },
        take: OWN_TAKE,
    });
    // The database only ignores case; the key decides.
    for (const e of listed) if (emailKey(e.workEmail) === address) own.add(e.id);
    return own;
}

/** What a caller names when they change an employment, and how it leads to one. */
const LEADS_TO: Readonly<Record<OwnSubject, { entity: string; where: (id: string) => Prisma.ErpEmploymentWhereInput }>> = {
    employment: { entity: 'ErpEmployment', where: (id) => ({ id }) },
    event: { entity: 'ErpEmploymentEvent', where: (id) => ({ events: { some: { id } } }) },
    submission: { entity: 'ErpEmploymentSubmission', where: (id) => ({ submissions: { some: { id } } }) },
    shift: { entity: 'ErpShift', where: (id) => ({ shifts: { some: { id } } }) },
    absence: { entity: 'ErpAbsence', where: (id) => ({ absences: { some: { id } } }) },
    sickDocument: { entity: 'ErpSickDocument', where: (id) => ({ sickDocuments: { some: { id } } }) },
    certificate: { entity: 'ErpNoiCertificate', where: (id) => ({ noiCertificates: { some: { id } } }) },
};
export type OwnSubject = 'employment' | 'event' | 'submission' | 'shift' | 'absence' | 'sickDocument' | 'certificate';
/** Their refusal's row would say who is away, or ill. */
const UNNAMED: ReadonlySet<OwnSubject> = new Set<OwnSubject>(['absence', 'sickDocument', 'certificate']);

/** Refuse with the one sentence every refusal here uses. */
export async function refuseOwnRecord(ctx: RequestContext, subject: OwnSubject, id: string): Promise<never> {
    return refuseHr(ctx, LEADS_TO[subject].entity, UNNAMED.has(subject) ? '-' : id, 'ERP_HR_OWN_RECORD');
}

/**
 * Asked after the key and before the write, in a transaction of its own, so
 * the refusal's audit row stands whatever the write does. A record the caller
 * may not open passes: the write answers its 404.
 */
export async function assertNotOwnRecord(ctx: RequestContext, subject: OwnSubject, id: string): Promise<void> {
    if (!isErpRecordId(id)) return;
    const own = await runInTenantReadContext(ctx, async (db) => {
        const e = await db.erpEmployment.findFirst({
            where: { AND: [LEADS_TO[subject].where(id), { tenantId: ctx.tenantId, ...openEmploymentWhere(ctx) }] },
            select: { employeeId: true },
        });
        return e !== null && (await ownEmployeeIdsInTx(db, ctx)).has(e.employeeId);
    });
    if (own) await refuseOwnRecord(ctx, subject, id);
}

/** Opening an employment for oneself, or naming one's own account on anybody's. */
export async function assertNotForSelf(
    ctx: RequestContext,
    input: { readonly employeeId?: string; readonly accountUserId?: string | null },
    employmentId = '-',
): Promise<void> {
    const { employeeId } = input;
    const self =
        (input.accountUserId ?? null) === actorId(ctx) ||
        (employeeId !== undefined && (await runInTenantReadContext(ctx, (db) => ownEmployeeIdsInTx(db, ctx))).has(employeeId));
    if (self) await refuseOwnRecord(ctx, 'employment', employmentId);
}
