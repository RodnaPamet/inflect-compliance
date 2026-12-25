/**
 * What is added to or taken from one person's pay besides the salary
 * (Inflect Business P23): allowances, bonuses, benefits, deductions, reliefs.
 *
 * The kind decides whether an amount is insured, taxed and paid out, so nobody
 * chooses that per person. A component is never edited: it is ended after its
 * last month, or withdrawn whole by ending it before its first. The amount and
 * the label are encrypted, a read of them is recorded, and no write answers
 * with one. Nobody changes their own.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { minorAsText, parseAmountMinor } from '@/lib/erp/ledger';
import { PAY_COMPONENT_KINDS, type PayComponentKind } from '@/lib/erp/payroll/types';
import { assertErpCommandId, erpStaleVersion } from '../../policy';
import { readEmploymentInTx } from '../employment-views';
import { assertNotOwnRecord } from '../own';
import { actorId, lockEmploymentInTx, memberNamesInTx } from '../records';
import { asPayrollRefusal, assertPayrollPrepare, assertPayrollRead } from './gate';
import { invalidField, mayChangePayInTx, readPayableEmploymentInTx, requireMonth, requireOneOf, requireReference } from './setup';

/** The newest components one list shows; it says when there are more. */
const COMPONENTS_LISTED = 500;
/** More components than one calculation reads. One past it is refused, never cut off. */
const COMPONENTS_READ_MAX = 20_000;

const componentSelect = {
    id: true, employmentId: true, componentKind: true, componentLabel: true, componentAmount: true, fromPeriod: true, toPeriod: true,
    sourceReference: true, componentStatus: true, recordedByUserId: true, recordedAt: true, endedByUserId: true, endedAt: true, version: true,
} satisfies Prisma.ErpPayComponentSelect;
type StoredComponent = Prisma.ErpPayComponentGetPayload<{ select: typeof componentSelect }>;
export type PayComponentRow = StoredComponent & { readonly amountMinor: number };

export interface PayComponentView {
    readonly id: string;
    readonly componentKind: PayComponentKind;
    readonly label: string;
    /** Decimal text in euro, always positive: the kind says which way it goes. */
    readonly amount: string;
    readonly fromPeriod: string;
    /** The last month, itself included; null while it goes on. */
    readonly toPeriod: string | null;
    readonly sourceReference: string;
    readonly status: 'ACTIVE' | 'ENDED';
    /** Ended before its first month, so it applies to none. */
    readonly withdrawn: boolean;
    readonly recordedByName: string | null;
    readonly recordedAt: string;
    readonly endedByName: string | null;
    readonly endedAt: string | null;
    readonly version: number;
    readonly can: { readonly end: boolean };
}

export interface PayComponentsView {
    readonly employmentId: string;
    readonly employmentNumber: string;
    /** Newest first. */
    readonly components: PayComponentView[];
    readonly truncated: boolean;
    readonly can: { readonly add: boolean };
}

/** Somebody's pay components, with their amounts. Each read is recorded. */
export async function listErpPayComponents(ctx: RequestContext, employmentId: string): Promise<PayComponentsView> {
    await assertPayrollRead(ctx, 'ErpEmployment', employmentId);
    return runInTenantReadContext(ctx, async (db) => {
        const e = await readEmploymentInTx(db, ctx, employmentId);
        const rows = await db.erpPayComponent.findMany({
            where: { tenantId: ctx.tenantId, employmentId: e.id }, orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
            select: componentSelect, take: COMPONENTS_LISTED + 1,
        });
        const shown = rows.slice(0, COMPONENTS_LISTED);
        const names = await memberNamesInTx(db, ctx.tenantId, shown.flatMap((c) => [c.recordedByUserId, c.endedByUserId]));
        const mayChange = await mayChangePayInTx(db, ctx, e);
        await logEvent(db, ctx, {
            action: 'ERP_PAY_READ', entityType: 'ErpEmployment', entityId: e.id, detailsJson: { category: 'access', event: 'erp_pay_read' },
        });
        return {
            employmentId: e.id, employmentNumber: e.employmentNumber, truncated: rows.length > shown.length, can: { add: mayChange },
            components: shown.map((c) => ({
                id: c.id, componentKind: c.componentKind, label: c.componentLabel, amount: c.componentAmount,
                fromPeriod: c.fromPeriod, toPeriod: c.toPeriod, sourceReference: c.sourceReference, status: c.componentStatus,
                withdrawn: c.toPeriod !== null && c.toPeriod < c.fromPeriod,
                recordedByName: names.get(c.recordedByUserId) ?? null, recordedAt: c.recordedAt.toISOString(),
                endedByName: c.endedByUserId ? (names.get(c.endedByUserId) ?? null) : null, endedAt: c.endedAt?.toISOString() ?? null,
                version: c.version, can: { end: mayChange && c.componentStatus === 'ACTIVE' },
            })),
        };
    });
}

export interface PayComponentInput {
    readonly componentKind: PayComponentKind;
    readonly label: string;
    /** Decimal text in euro, above zero. */
    readonly amount: string;
    readonly fromPeriod: string;
    /** The last month, itself included; null or absent when it goes on. */
    readonly toPeriod?: string | null;
    readonly sourceReference: string;
    readonly commandId: string;
}

/** What a write answers: never the amount, whose every read is recorded. */
export interface PayComponentReceipt {
    readonly id: string;
    readonly status: 'ACTIVE' | 'ENDED';
    readonly toPeriod: string | null;
    readonly version: number;
    readonly replayed: boolean;
}

const receiptOf = (c: StoredComponent, replayed: boolean): PayComponentReceipt => ({
    id: c.id, status: c.componentStatus, toPeriod: c.toPeriod, version: c.version, replayed,
});

function checkComponent(input: PayComponentInput) {
    const componentLabel = sanitizePlainText(input.label).trim();
    if (componentLabel.length < 1 || componentLabel.length > 200) throw badRequest('A label is 1 to 200 characters.', invalidField('label'));
    const minor = parseAmountMinor(input.amount);
    if (minor === null) throw badRequest('An amount is positive decimal text with at most two decimals.', invalidField('amount'));
    const fromPeriod = requireMonth(input.fromPeriod, 'fromPeriod');
    const toPeriod = input.toPeriod ? requireMonth(input.toPeriod, 'toPeriod') : null;
    if (toPeriod !== null && toPeriod < fromPeriod) throw badRequest('The last month comes before the first.', invalidField('toPeriod'));
    return {
        componentKind: requireOneOf(input.componentKind, PAY_COMPONENT_KINDS, 'componentKind'), componentLabel, componentAmount: minorAsText(minor),
        fromPeriod, toPeriod, sourceReference: requireReference(input.sourceReference, 'sourceReference'),
    };
}

const CONTENT = ['componentKind', 'componentLabel', 'componentAmount', 'fromPeriod', 'sourceReference'] as const;

/** Add a component to somebody's pay from a month on. */
export async function addErpPayComponent(ctx: RequestContext, employmentId: string, input: PayComponentInput): Promise<PayComponentReceipt> {
    await assertPayrollPrepare(ctx, 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    const commandId = assertErpCommandId(input.commandId);
    const content = checkComponent(input);
    return runInTenantContext(ctx, (db) =>
        asPayrollRefusal(async () => {
            await lockEmploymentInTx(db, ctx.tenantId, employmentId);
            const e = await readPayableEmploymentInTx(db, ctx, employmentId);
            const prior = await db.erpPayComponent.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: componentSelect });
            if (prior) {
                // An ending since moved only the last month, so an ended one is not compared by it.
                const same = prior.employmentId === e.id && prior.recordedByUserId === ctx.userId && CONTENT.every((k) => prior[k] === content[k])
                    && (prior.componentStatus === 'ENDED' || prior.toPeriod === content.toPeriod);
                if (!same) throw new ConflictError('This command id was used for another change.', { reason: 'ERP_HR_COMMAND_REUSED' });
                return receiptOf(prior, true);
            }
            const made = await db.erpPayComponent.create({
                data: { tenantId: ctx.tenantId, employmentId: e.id, ...content, recordedByUserId: actorId(ctx), commandId },
                select: componentSelect,
            });
            await logEvent(db, ctx, {
                action: 'ERP_PAY_COMPONENT_ADDED', entityType: 'ErpEmployment', entityId: e.id,
                detailsJson: {
                    category: 'custom', event: 'erp_pay_component_added', componentId: made.id, componentKind: content.componentKind,
                    fromPeriod: content.fromPeriod, toPeriod: content.toPeriod,
                },
            });
            return receiptOf(made, false);
        }),
    );
}

export interface PayComponentEndInput {
    readonly expectedVersion: number;
    /** The last month it applies to; a month before its first withdraws it whole. */
    readonly toPeriod: string;
}

/** End a component after a month, once, and never later than it already said. */
export async function endErpPayComponent(
    ctx: RequestContext, employmentId: string, componentId: string, input: PayComponentEndInput,
): Promise<PayComponentReceipt> {
    await assertPayrollPrepare(ctx, 'ErpEmployment', employmentId);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    const toPeriod = requireMonth(input.toPeriod, 'toPeriod');
    return runInTenantContext(ctx, (db) =>
        asPayrollRefusal(async () => {
            await lockEmploymentInTx(db, ctx.tenantId, employmentId);
            const e = await readPayableEmploymentInTx(db, ctx, employmentId);
            const c = await db.erpPayComponent.findFirst({
                where: { id: componentId, tenantId: ctx.tenantId, employmentId: e.id }, select: componentSelect,
            });
            if (!c) throw notFound('Pay component not found.', { reason: 'ERP_HR_NOT_FOUND' });
            if (c.componentStatus === 'ENDED' && c.toPeriod === toPeriod && c.version === input.expectedVersion + 1 && c.endedByUserId === ctx.userId) {
                return receiptOf(c, true);
            }
            if (c.version !== input.expectedVersion || c.componentStatus !== 'ACTIVE') throw erpStaleVersion('pay component', receiptOf(c, false));
            if (c.toPeriod !== null && toPeriod > c.toPeriod) {
                throw new ConflictError('This component already ends earlier. Add a new one for the later months.', {
                    reason: 'ERP_PAYROLL_COMPONENT_ENDS_EARLIER', toPeriod: c.toPeriod,
                });
            }
            const ended = await db.erpPayComponent.update({
                where: { id: c.id, version: c.version },
                data: { toPeriod, componentStatus: 'ENDED', endedByUserId: actorId(ctx), endedAt: new Date(), version: { increment: 1 } },
                select: componentSelect,
            });
            await logEvent(db, ctx, {
                action: 'ERP_PAY_COMPONENT_ENDED', entityType: 'ErpEmployment', entityId: e.id,
                detailsJson: { category: 'custom', event: 'erp_pay_component_ended', componentId: c.id, toPeriod, withdrawn: toPeriod < c.fromPeriod },
            });
            return receiptOf(ended, false);
        }),
    );
}

function withMinor(c: StoredComponent): PayComponentRow {
    const amountMinor = parseAmountMinor(c.componentAmount);
    if (amountMinor === null) throw internal('A stored pay component has no readable amount.');
    return { ...c, amountMinor };
}

/** What applies to each employment in a service month, ended ones up to their last month included, oldest first. */
export async function componentsInForceInTx(
    db: PrismaTx, tenantId: string, employmentIds: readonly string[], periodCode: string,
): Promise<Map<string, PayComponentRow[]>> {
    const rows = await db.erpPayComponent.findMany({
        where: {
            tenantId, employmentId: { in: [...employmentIds] }, fromPeriod: { lte: periodCode },
            OR: [{ toPeriod: null }, { toPeriod: { gte: periodCode } }],
        },
        orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
        select: componentSelect,
        take: COMPONENTS_READ_MAX + 1,
    });
    if (rows.length > COMPONENTS_READ_MAX) throw internal('More pay components than one calculation reads.');
    return Map.groupBy(rows.map(withMinor), (c) => c.employmentId);
}
