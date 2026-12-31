/**
 * What the in-product assistant reads of CRM's customers, contacts and orders,
 * for the signed-in person who asked it.
 *
 * Reads of their own, beside those of the screens, because what they return goes
 * to the AI provider: each selects only the columns it returns. A contact's
 * e-mail address and telephone number are never loaded here. Whether one is on
 * record is read from its lookup hash, and the card below the answer reads the
 * rest in the person's browser (`GET /crm/people?ids=`). Company numbers, the
 * order's references and notes, and who made or changed a record stay out too.
 *
 * Who may see what is the screens' own rule: the same `visible…Where`.
 */
import type { CrmAccountStatus, CrmSalesOrderStatus, Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { formatMinorAsDecimal } from '@/lib/crm/money';
import { nameKey } from '@/lib/crm/normalize';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';

import { salesOrderReference } from './order-policy';
import { visibleOrderWhere } from './orders';
import { assertCrm, visiblePersonWhere, visibleRecordWhere } from './policy';
import { quoteReference } from './quote-views';
import { readOrderFulfilmentInTx } from './stock-fulfilment';
import { escapeLike } from '@/lib/db/like-text';

/**
 * Rows on a page. One result shows the model at most 24,000 bytes, and what is
 * cut is its end, where `nextCursor` stands.
 */
export const CRM_ASSISTANT_PAGE = 25;
/** At most this many contacts of one customer. */
const LINKS_MAX = 50;
/** Customers shown of one contact, in a list of them: a page of 25 has to fit. */
const CUSTOMERS_OF_ONE = 3;
/** At most this many lines of one order. */
const LINES_MAX = 50;

interface Page<T> {
    /** How many there are in all, with the filters of the call. */
    total: number;
    items: T[];
    nextCursor: string | null;
}

/** One past the page is read, so that a cut is known and not guessed. */
function pageOf<R extends { id: string }, T>(total: number, rows: readonly R[], view: (row: R) => T): Page<T> {
    const shown = rows.slice(0, CRM_ASSISTANT_PAGE);
    return { total, items: shown.map(view), nextCursor: rows.length > CRM_ASSISTANT_PAGE ? shown[shown.length - 1]!.id : null };
}

const paging = (cursor: string | undefined) => ({ take: CRM_ASSISTANT_PAGE + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });

// ─── Customers ──────────────────────────────────────────────────────────────

export interface CrmAssistantCustomer {
    accountId: string;
    name: string;
    status: CrmAccountStatus;
    ownerUserId: string | null;
}

export interface CrmAssistantContactLink {
    personId: string;
    name: string;
    /** Their role there, as somebody typed it. */
    role: string | null;
}

const customerSelect = { id: true, name: true, status: true, ownerUserId: true } satisfies Prisma.CrmAccountSelect;
const toCustomer = (row: Prisma.CrmAccountGetPayload<{ select: typeof customerSelect }>): CrmAssistantCustomer => ({
    accountId: row.id, name: row.name, status: row.status, ownerUserId: row.ownerUserId,
});

/** The customers the caller may see, most recently changed first, and how many there are. */
export async function findCrmCustomers(
    ctx: RequestContext,
    input: { q?: string; status?: CrmAccountStatus; ownerUserId?: string; cursor?: string } = {},
): Promise<Page<CrmAssistantCustomer>> {
    await assertCrm(ctx, 'view', 'CrmAccount');
    const key = nameKey(input.q);
    const where: Prisma.CrmAccountWhereInput = {
        tenantId: ctx.tenantId,
        ...visibleRecordWhere(ctx),
        ...(input.status ? { status: input.status } : {}),
        ...(input.ownerUserId ? { ownerUserId: input.ownerUserId === 'none' ? null : input.ownerUserId } : {}),
        ...(key ? { nameKey: { contains: escapeLike(key) } } : {}),
    };
    return runInTenantContext(ctx, async (db) => {
        const total = await db.crmAccount.count({ where });
        const rows = await db.crmAccount.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], ...paging(input.cursor), select: customerSelect });
        return pageOf(total, rows, toCustomer);
    });
}

export interface CrmAssistantCustomerDetail extends CrmAssistantCustomer {
    contacts: CrmAssistantContactLink[];
    /** There are more contacts than these. */
    moreContacts: boolean;
}

/** One customer, with the contacts the caller may see. */
export async function readCrmCustomer(ctx: RequestContext, accountId: string): Promise<CrmAssistantCustomerDetail> {
    await assertCrm(ctx, 'view', 'CrmAccount', accountId);
    return runInTenantContext(ctx, async (db) => {
        const row = await db.crmAccount.findFirst({ where: { id: accountId, tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) }, select: customerSelect });
        if (!row) throw notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' });
        const links = await db.crmAccountPerson.findMany({
            where: { tenantId: ctx.tenantId, accountId, person: visiblePersonWhere(ctx) },
            select: { role: true, person: { select: { id: true, fullName: true } } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: LINKS_MAX + 1,
        });
        return {
            ...toCustomer(row),
            contacts: links.slice(0, LINKS_MAX).map((l) => ({ personId: l.person.id, name: l.person.fullName, role: l.role })),
            moreContacts: links.length > LINKS_MAX,
        };
    });
}

// ─── Contacts ───────────────────────────────────────────────────────────────

export interface CrmAssistantContact {
    personId: string;
    name: string;
    /** Whether one is on record. It is shown to the person below the answer, and never returned here. */
    emailOnRecord: boolean;
    phoneOnRecord: boolean;
    customers: { accountId: string; name: string; role: string | null }[];
    /** They belong to more customers than these. */
    moreCustomers: boolean;
}

/** The contacts the caller may see, most recently changed first, without their contact details. */
export async function findCrmContacts(ctx: RequestContext, input: { q?: string; accountId?: string; cursor?: string } = {}): Promise<Page<CrmAssistantContact>> {
    await assertCrm(ctx, 'view', 'CrmPerson');
    const key = nameKey(input.q);
    const where: Prisma.CrmPersonWhereInput = {
        tenantId: ctx.tenantId,
        ...visiblePersonWhere(ctx),
        ...(key ? { nameKey: { contains: escapeLike(key) } } : {}),
        // A customer the caller may not see has no contacts for them either.
        ...(input.accountId ? { accounts: { some: { accountId: input.accountId, account: visibleRecordWhere(ctx) } } } : {}),
    };
    return runInTenantContext(ctx, async (db) => {
        const total = await db.crmPerson.count({ where });
        const rows = await db.crmPerson.findMany({
            where,
            orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
            ...paging(input.cursor),
            select: {
                id: true,
                fullName: true,
                // Never `emailAddress` or `phoneNumber`: see the head of this file.
                emailHash: true,
                phoneHash: true,
                accounts: {
                    where: { account: visibleRecordWhere(ctx) },
                    select: { role: true, account: { select: { id: true, name: true } } },
                    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                    take: CUSTOMERS_OF_ONE + 1,
                },
            },
        });
        return pageOf(total, rows, (row) => ({
            personId: row.id,
            name: row.fullName,
            emailOnRecord: row.emailHash !== null,
            phoneOnRecord: row.phoneHash !== null,
            customers: row.accounts.slice(0, CUSTOMERS_OF_ONE).map((l) => ({ accountId: l.account.id, name: l.account.name, role: l.role })),
            moreCustomers: row.accounts.length > CUSTOMERS_OF_ONE,
        }));
    });
}

// ─── Orders ─────────────────────────────────────────────────────────────────

export interface CrmAssistantOrder {
    orderId: string;
    /** `SO-0001`. */
    orderReference: string;
    status: CrmSalesOrderStatus;
    accountId: string;
    accountName: string;
    dealTitle: string;
    /** `Q-0001`. */
    quoteReference: string;
    currency: string;
    /** Decimal text. */
    net: string;
    tax: string;
    gross: string;
    openedAt: Date;
    confirmedAt: Date | null;
    cancelReasonCode: string | null;
}

const orderSelect = {
    id: true, orderNumber: true, status: true, accountId: true, quoteNumber: true, currency: true,
    netMinor: true, taxMinor: true, grossMinor: true, createdAt: true, confirmedAt: true, cancelReasonCode: true,
    revision: { select: { quote: { select: { deal: { select: { title: true, account: { select: { name: true } } } } } } } },
} satisfies Prisma.CrmSalesOrderSelect;

function toOrder(row: Prisma.CrmSalesOrderGetPayload<{ select: typeof orderSelect }>): CrmAssistantOrder {
    const { deal } = row.revision.quote;
    const amount = (minor: number) => formatMinorAsDecimal(minor, row.currency);
    return {
        orderId: row.id, orderReference: salesOrderReference(row.orderNumber), status: row.status,
        accountId: row.accountId, accountName: deal.account.name, dealTitle: deal.title, quoteReference: quoteReference(row.quoteNumber),
        currency: row.currency, net: amount(row.netMinor), tax: amount(row.taxMinor), gross: amount(row.grossMinor),
        openedAt: row.createdAt, confirmedAt: row.confirmedAt, cancelReasonCode: row.cancelReasonCode,
    };
}

/** The orders the caller may see (their deals'), newest first, and how many there are. */
export async function findCrmOrders(ctx: RequestContext, input: { status?: CrmSalesOrderStatus; accountId?: string; cursor?: string } = {}): Promise<Page<CrmAssistantOrder>> {
    await assertCrm(ctx, 'view', 'CrmSalesOrder');
    const where: Prisma.CrmSalesOrderWhereInput = {
        tenantId: ctx.tenantId,
        ...visibleOrderWhere(ctx),
        ...(input.status ? { status: input.status } : {}),
        ...(input.accountId ? { accountId: input.accountId } : {}),
    };
    return runInTenantContext(ctx, async (db) => {
        const total = await db.crmSalesOrder.count({ where });
        const rows = await db.crmSalesOrder.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...paging(input.cursor), select: orderSelect });
        return pageOf(total, rows, toOrder);
    });
}

export interface CrmAssistantOrderLine {
    label: string;
    unit: string;
    /** Decimal text, as the rest of these. */
    ordered: string;
    delivered: string;
    returned: string;
    gross: string;
}

export interface CrmAssistantOrderDetail extends CrmAssistantOrder {
    lineCount: number;
    lines: CrmAssistantOrderLine[];
}

/** `SO-0007`, or `7`, as people name an order. */
const ORDER_REFERENCE = /^(?:SO-)?0*(\d{1,9})$/i;

async function orderIn(db: PrismaTx, ctx: RequestContext, order: string) {
    const number = ORDER_REFERENCE.exec(order.trim())?.[1];
    const row = await db.crmSalesOrder.findFirst({
        where: { tenantId: ctx.tenantId, ...visibleOrderWhere(ctx), ...(number ? { orderNumber: Number(number) } : { id: order }) },
        select: { ...orderSelect, lineCount: true },
    });
    if (!row) throw notFound('Sales order not found.', { reason: 'CRM_ORDER_NOT_FOUND' });
    return row;
}

/** One order, by its reference or its id, with its lines and what was delivered and returned of each. */
export async function readCrmOrder(ctx: RequestContext, order: string): Promise<CrmAssistantOrderDetail> {
    await assertCrm(ctx, 'view', 'CrmSalesOrder', order);
    return runInTenantContext(ctx, async (db) => {
        const row = await orderIn(db, ctx, order);
        const lines = await db.crmSalesOrderLine.findMany({
            where: { tenantId: ctx.tenantId, orderId: row.id },
            orderBy: { position: 'asc' },
            take: LINES_MAX,
            select: { position: true, lineLabel: true, unitLabel: true, quantity: true, grossMinor: true },
        });
        const { lines: moved } = await readOrderFulfilmentInTx(db, ctx.tenantId, row.id, lines);
        return {
            ...toOrder(row),
            lineCount: row.lineCount,
            lines: lines.map((line, i) => ({
                label: line.lineLabel, unit: line.unitLabel, ordered: moved[i]!.ordered, delivered: moved[i]!.delivered, returned: moved[i]!.returned,
                gross: formatMinorAsDecimal(line.grossMinor, row.currency),
            })),
        };
    });
}
