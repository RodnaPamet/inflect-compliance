/**
 * What an employee stated to the employer for monthly tax reliefs (P29): their
 * children, and a reduced working capacity of their own.
 *
 * A statement says everything from a month on and is written once. A change is
 * a new statement, and one that states nothing ends the reliefs; the latest
 * number for a month decides. Children's birth days and a disability are the
 * most private thing payroll keeps, so they are encrypted together, every read
 * of them is recorded, and no audit row, refusal or receipt says what they
 * are. Nobody records their own.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { canonicalJson } from '@/lib/canonical-json';
import { badRequest, ConflictError, internal } from '@/lib/errors/types';
import { parseReliefFacts, RELIEF_CHILDREN_MAX, type ReliefFacts } from '@/lib/erp/payroll/reliefs';
import { rulesetForPeriod } from '@/lib/erp/payroll/rulesets';
import { erpStaleVersion } from '../../policy';
import { HR_CHILD_TAKE, readEmploymentInTx, type EmploymentRecord } from '../employment-views';
import { assertNotOwnRecord } from '../own';
import { actorId, lockEmploymentInTx, memberNamesInTx, requireDay, todayIn } from '../records';
import { asPayrollRefusal, assertPayrollPrepare, assertPayrollRead } from './gate';
import { invalidField, mayChangePayInTx, readPayableEmploymentInTx, requireMonth, requireReference } from './setup';

const statementSelect = {
    id: true, employmentId: true, effectiveFrom: true, statementNumber: true, reliefFacts: true, sourceReference: true, recordedByUserId: true, recordedAt: true,
} satisfies Prisma.ErpReliefStatementSelect;
type StoredStatement = Prisma.ErpReliefStatementGetPayload<{ select: typeof statementSelect }>;

export interface ReliefStatementItem extends ReliefFacts {
    readonly id: string;
    readonly statementNumber: number;
    /** `YYYY-MM`. */
    readonly effectiveFrom: string;
    readonly sourceReference: string;
    /** A later number for the same month replaced it. */
    readonly replaced: boolean;
    readonly recordedByName: string | null;
    readonly recordedAt: string;
}

export interface ReliefStatementsView {
    readonly employmentId: string;
    readonly employmentNumber: string;
    /** 0 before any. The next statement names it. */
    readonly latestNumber: number;
    /** Newest first. */
    readonly statements: ReliefStatementItem[];
    readonly can: { readonly record: boolean };
}

function factsOf(row: Pick<StoredStatement, 'reliefFacts'>): ReliefFacts {
    const facts = parseReliefFacts(row.reliefFacts);
    if (!facts) throw internal('A stored relief statement cannot be read.');
    return facts;
}

async function viewInTx(db: PrismaTx, ctx: RequestContext, e: EmploymentRecord): Promise<ReliefStatementsView> {
    const rows = await db.erpReliefStatement.findMany({
        where: { tenantId: ctx.tenantId, employmentId: e.id }, orderBy: { statementNumber: 'desc' }, select: statementSelect, take: HR_CHILD_TAKE,
    });
    const names = await memberNamesInTx(db, ctx.tenantId, rows.map((r) => r.recordedByUserId));
    return {
        employmentId: e.id, employmentNumber: e.employmentNumber, latestNumber: rows[0]?.statementNumber ?? 0,
        statements: rows.map((r, i) => ({
            id: r.id, statementNumber: r.statementNumber, effectiveFrom: r.effectiveFrom, ...factsOf(r), sourceReference: r.sourceReference,
            replaced: rows.slice(0, i).some((later) => later.effectiveFrom === r.effectiveFrom),
            recordedByName: names.get(r.recordedByUserId) ?? null, recordedAt: r.recordedAt.toISOString(),
        })),
        can: { record: await mayChangePayInTx(db, ctx, e) },
    };
}

/** Everything somebody stated. Each read is recorded. */
export async function listErpReliefStatements(ctx: RequestContext, employmentId: string): Promise<ReliefStatementsView> {
    await assertPayrollRead(ctx, 'ErpEmployment', employmentId);
    return runInTenantReadContext(ctx, async (db) => {
        const view = await viewInTx(db, ctx, await readEmploymentInTx(db, ctx, employmentId));
        await logEvent(db, ctx, {
            action: 'ERP_PAY_READ', entityType: 'ErpEmployment', entityId: employmentId, detailsJson: { category: 'access', event: 'erp_pay_read' },
        });
        return view;
    });
}

export interface ReliefStatementInput extends ReliefFacts {
    readonly effectiveFrom: string;
    readonly sourceReference: string;
    /** The latest number on screen; 0 before the first. */
    readonly expectedNumber: number;
}

function checkFacts(input: ReliefStatementInput, effectiveFrom: string): ReliefFacts {
    if (input.children.length > RELIEF_CHILDREN_MAX) throw badRequest('One statement names at most 15 children.', invalidField('children'));
    const today = todayIn('Europe/Sofia', new Date());
    const children = input.children.map((c, at) => {
        const bornOn = requireDay(c.bornOn, `children.${at}.bornOn`);
        if (bornOn > today) throw badRequest('A birth day is not in the future.', invalidField(`children.${at}.bornOn`));
        return { bornOn, disabled: c.disabled };
    });
    if (input.reducedCapacity === null) return { children, reducedCapacity: null };
    const through = input.reducedCapacity.throughPeriod;
    const throughPeriod = through === null ? null : requireMonth(through, 'reducedCapacity.throughPeriod');
    if (throughPeriod !== null && throughPeriod < effectiveFrom) {
        throw badRequest('The last month comes before the first.', invalidField('reducedCapacity.throughPeriod'));
    }
    return { children, reducedCapacity: { throughPeriod } };
}

/** Record a statement from a month on. Recording the latest one again changes nothing. */
export async function recordErpReliefStatement(
    ctx: RequestContext, employmentId: string, input: ReliefStatementInput,
): Promise<ReliefStatementsView & { replayed: boolean }> {
    await assertPayrollPrepare(ctx, 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    const effectiveFrom = requireMonth(input.effectiveFrom, 'effectiveFrom');
    if (rulesetForPeriod(effectiveFrom)?.childRelief === undefined) {
        throw new ConflictError('The payroll rules of that month give no reliefs through the employer.', {
            reason: 'ERP_PAYROLL_NO_RELIEFS_THEN', periodCode: effectiveFrom,
        });
    }
    const reliefFacts = canonicalJson(checkFacts(input, effectiveFrom));
    const sourceReference = requireReference(input.sourceReference, 'sourceReference');
    return runInTenantContext(ctx, (db) =>
        asPayrollRefusal(async () => {
            await lockEmploymentInTx(db, ctx.tenantId, employmentId);
            const e = await readPayableEmploymentInTx(db, ctx, employmentId);
            const last = await db.erpReliefStatement.findFirst({
                where: { tenantId: ctx.tenantId, employmentId: e.id }, orderBy: { statementNumber: 'desc' }, select: statementSelect,
            });
            if (last && last.effectiveFrom === effectiveFrom && last.reliefFacts === reliefFacts && last.sourceReference === sourceReference) {
                return { ...(await viewInTx(db, ctx, e)), replayed: true };
            }
            // The refusal carries the number alone: what was stated since is read again, on record.
            if ((last?.statementNumber ?? 0) !== input.expectedNumber) throw erpStaleVersion('relief statement', { latestNumber: last?.statementNumber ?? 0 });
            const statementNumber = input.expectedNumber + 1;
            const made = await db.erpReliefStatement.create({
                data: { tenantId: ctx.tenantId, employmentId: e.id, statementNumber, effectiveFrom, reliefFacts, sourceReference, recordedByUserId: actorId(ctx) },
                select: { id: true },
            });
            await logEvent(db, ctx, {
                action: 'ERP_PAY_RELIEFS_STATED', entityType: 'ErpEmployment', entityId: e.id,
                detailsJson: { category: 'custom', event: 'erp_pay_reliefs_stated', statementId: made.id, statementNumber, effectiveFrom },
            });
            return { ...(await viewInTx(db, ctx, e)), replayed: false };
        }),
    );
}

export interface ReliefsInForce {
    readonly id: string;
    readonly facts: ReliefFacts;
}

/** Each employment's statement in a service month: the one that starts latest by then, the last recorded of a month. */
export async function reliefsInForceInTx(
    db: PrismaTx, tenantId: string, employmentIds: readonly string[], periodCode: string,
): Promise<Map<string, ReliefsInForce>> {
    const rows = await db.erpReliefStatement.findMany({
        where: { tenantId, employmentId: { in: [...employmentIds] }, effectiveFrom: { lte: periodCode } },
        distinct: ['employmentId'],
        orderBy: [{ employmentId: 'asc' }, { effectiveFrom: 'desc' }, { statementNumber: 'desc' }],
        select: statementSelect,
        take: Math.max(1, employmentIds.length),
    });
    return new Map(rows.map((r) => [r.employmentId, { id: r.id, facts: factsOf(r) }]));
}
