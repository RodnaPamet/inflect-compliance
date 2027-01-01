/**
 * Which ledger accounts payroll's totals post to (Inflect Business P23).
 *
 * Two expenses and one account per liability. Choosing them is accounting's
 * act as well as payroll's, so it asks for both keys. A change is a new map,
 * and the highest number is the one in use.
 *
 * An account a run could never post to is refused here, not on pay day: a
 * parent, another subledger's control account, a closed one, one in another
 * currency, or one that needs a dimension payroll does not carry. A RESTRICTED
 * account is accepted and flagged, because the journal then waits as a draft
 * until a second person posts it.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal } from '@/lib/errors/types';
import { PAYROLL_POSTING_ROLES, type PayrollPostingRole } from '@/lib/erp/payroll/posting';
import { assertErp, erpStaleVersion, holdsErpKey, isErpRecordId } from '../../policy';
import { actorId, memberNamesInTx } from '../records';
import { asPayrollRefusal, assertPayrollPrepare, assertPayrollRead, lockPayrollInTx } from './gate';
import { invalidField, mayPreparePayroll, readPayrollBookInTx } from './setup';

const COLUMN = {
    WAGES_EXPENSE: 'wagesExpenseAccountId',
    EMPLOYER_CONTRIBUTIONS_EXPENSE: 'contributionsExpenseAccountId',
    NET_PAY: 'netPayAccountId',
    INCOME_TAX: 'incomeTaxAccountId',
    STATE_INSURANCE: 'stateInsuranceAccountId',
    SUPPLEMENTARY_PENSION: 'supplementaryPensionAccountId',
    PROFESSIONAL_PENSION: 'professionalPensionAccountId',
    HEALTH_INSURANCE: 'healthInsuranceAccountId',
    NET_DEDUCTIONS: 'netDeductionsAccountId',
    VOUCHER_TAX: 'voucherTaxAccountId',
} as const satisfies Record<PayrollPostingRole, string>;

const mapSelect = {
    id: true, mapNumber: true, wagesExpenseAccountId: true, contributionsExpenseAccountId: true, netPayAccountId: true,
    incomeTaxAccountId: true, stateInsuranceAccountId: true, supplementaryPensionAccountId: true, professionalPensionAccountId: true,
    healthInsuranceAccountId: true, netDeductionsAccountId: true, voucherTaxAccountId: true, preparedByUserId: true, preparedAt: true,
} satisfies Prisma.ErpPayrollPostingMapSelect;
type MapRow = Prisma.ErpPayrollPostingMapGetPayload<{ select: typeof mapSelect }>;

const accountSelect = {
    id: true, code: true, label: true, kind: true, controlKind: true, currency: true, restricted: true, requiredDimensions: true, effectiveTo: true,
} satisfies Prisma.ErpAccountSelect;
type AccountRow = Prisma.ErpAccountGetPayload<{ select: typeof accountSelect }>;

export interface PostingAccount {
    readonly accountId: string;
    readonly code: string;
    readonly label: string;
    readonly restricted: boolean;
}
/** Every part has an account, but the tax on food vouchers on a map set before there was one. */
export type PostingAccounts = Readonly<Record<Exclude<PayrollPostingRole, 'VOUCHER_TAX'>, PostingAccount>> & { readonly VOUCHER_TAX: PostingAccount | null };

/** A map, as a run posts with it. */
export interface PostingMapInUse extends MapRow {
    readonly accounts: PostingAccounts;
    /** A chosen account is restricted, so the journal waits for a second person. */
    readonly restricted: boolean;
}

async function accountsInTx(db: PrismaTx, tenantId: string, bookId: string, ids: readonly string[]): Promise<Map<string, AccountRow>> {
    const wanted = [...new Set(ids)];
    const rows = await db.erpAccount.findMany({ where: { tenantId, bookId, id: { in: wanted } }, select: accountSelect, take: wanted.length });
    return new Map(rows.map((a) => [a.id, a]));
}

/** The map in use: the highest number, or null before one is set. */
export async function postingMapInTx(db: PrismaTx, tenantId: string, bookId: string): Promise<PostingMapInUse | null> {
    const row = await db.erpPayrollPostingMap.findFirst({ where: { tenantId, bookId }, orderBy: { mapNumber: 'desc' }, select: mapSelect });
    return row && withAccountsInTx(db, tenantId, bookId, row);
}

/** A run is posted with the map it was prepared under, so one prepared under none could never be posted. */
export async function assertPostingMapInTx(db: PrismaTx, tenantId: string, bookId: string): Promise<void> {
    const map = await db.erpPayrollPostingMap.findFirst({ where: { tenantId, bookId }, select: { id: true } });
    if (!map) throw postingMapMissing();
}

/** A run that withholds tax on food vouchers has to have somewhere to book it, or it could never be posted. */
export async function assertVoucherAccountInTx(db: PrismaTx, tenantId: string, bookId: string, voucherTaxMinor: number): Promise<void> {
    if (voucherTaxMinor === 0) return;
    const map = await db.erpPayrollPostingMap.findFirst({ where: { tenantId, bookId }, orderBy: { mapNumber: 'desc' }, select: { voucherTaxAccountId: true } });
    if (!map?.voucherTaxAccountId) {
        throw new ConflictError('Choose the account for the tax on food vouchers first.', { reason: 'ERP_PAYROLL_VOUCHER_ACCOUNT_MISSING' });
    }
}

export const postingMapMissing = () =>
    new ConflictError('Choose the accounts payroll is posted to first.', { reason: 'ERP_PAYROLL_POSTING_MAP_MISSING' });

/** The map a run was approved with, whatever is in use now. Null when none was set by then. */
export async function pinnedPostingMapInTx(
    db: PrismaTx, tenantId: string, run: { readonly bookId: string; readonly postingMapId: string | null },
): Promise<PostingMapInUse | null> {
    if (run.postingMapId === null) return null;
    const row = await db.erpPayrollPostingMap.findFirst({ where: { tenantId, bookId: run.bookId, id: run.postingMapId }, select: mapSelect });
    if (!row) throw internal('A pay run names a payroll posting map that is gone.');
    return withAccountsInTx(db, tenantId, run.bookId, row);
}

async function withAccountsInTx(db: PrismaTx, tenantId: string, bookId: string, row: MapRow): Promise<PostingMapInUse> {
    const known = await accountsInTx(db, tenantId, bookId, PAYROLL_POSTING_ROLES.flatMap((role) => row[COLUMN[role]] ?? []));
    const accountOf = (id: string): PostingAccount => {
        const a = known.get(id);
        if (!a) throw internal('A payroll posting map names an account that is gone.');
        return { accountId: a.id, code: a.code, label: a.label, restricted: a.restricted };
    };
    const { VOUCHER_TAX: _later, ...columns } = COLUMN;
    const accounts: PostingAccounts = {
        ...(Object.fromEntries(Object.entries(columns).map(([role, column]) => [role, accountOf(row[column])])) as Omit<PostingAccounts, 'VOUCHER_TAX'>),
        VOUCHER_TAX: row.voucherTaxAccountId === null ? null : accountOf(row.voucherTaxAccountId),
    };
    return { ...row, accounts, restricted: Object.values(accounts).some((a) => a?.restricted === true) };
}

export interface PostingMapView {
    readonly bookId: string;
    /** 0 before one is set. The next change names it. */
    readonly mapNumber: number;
    readonly accounts: PostingAccounts | null;
    readonly restricted: boolean;
    readonly preparedByName: string | null;
    readonly preparedAt: string | null;
    readonly can: { readonly set: boolean };
}

async function viewInTx(db: PrismaTx, ctx: RequestContext, bookId: string, bookOpen: boolean): Promise<PostingMapView> {
    const map = await postingMapInTx(db, ctx.tenantId, bookId);
    const names = await memberNamesInTx(db, ctx.tenantId, [map?.preparedByUserId ?? null]);
    return {
        bookId, mapNumber: map?.mapNumber ?? 0, accounts: map?.accounts ?? null, restricted: map?.restricted ?? false,
        preparedByName: map ? (names.get(map.preparedByUserId) ?? null) : null, preparedAt: map?.preparedAt.toISOString() ?? null,
        can: { set: bookOpen && mayPreparePayroll(ctx) && holdsErpKey(ctx, 'accounting_manage') },
    };
}

/** The accounts payroll posts to now. */
export async function readErpPayrollPostingMap(ctx: RequestContext, bookId: string): Promise<PostingMapView> {
    await assertPayrollRead(ctx, 'ErpPayrollPostingMap');
    return runInTenantReadContext(ctx, async (db) => {
        const book = await readPayrollBookInTx(db, ctx, bookId, false);
        return viewInTx(db, ctx, bookId, book.open);
    });
}

/** Why payroll could never post to an account, or null. */
function accountRefusal(a: AccountRow): 'NOT_POSTING' | 'OTHER_SUBLEDGER' | 'CLOSED' | 'CURRENCY' | 'NEEDS_DIMENSION' | null {
    if (a.kind !== 'POSTING') return 'NOT_POSTING';
    if (a.controlKind !== 'NONE' && a.controlKind !== 'PAYROLL') return 'OTHER_SUBLEDGER';
    if (a.effectiveTo !== null) return 'CLOSED';
    if (a.currency !== null && a.currency !== 'EUR') return 'CURRENCY';
    return a.requiredDimensions.length > 0 ? 'NEEDS_DIMENSION' : null;
}

export interface PostingMapInput {
    /** The map on screen; 0 before the first. */
    readonly expectedMapNumber: number;
    /** An account id for each role. */
    readonly accounts: Readonly<Record<PayrollPostingRole, string>>;
}

/** Choose the accounts. Choosing the ones already in use changes nothing. */
export async function setErpPayrollPostingMap(
    ctx: RequestContext, bookId: string, input: PostingMapInput,
): Promise<PostingMapView & { replayed: boolean }> {
    await assertPayrollPrepare(ctx, 'ErpPayrollPostingMap');
    await assertErp(ctx, 'accounting_manage', 'ErpPayrollPostingMap');
    for (const role of PAYROLL_POSTING_ROLES) {
        if (!isErpRecordId(input.accounts[role])) throw badRequest('Choose an account for every part of payroll.', invalidField(`accounts.${role}`));
    }
    return runInTenantContext(ctx, (db) =>
        asPayrollRefusal(async () => {
            await readPayrollBookInTx(db, ctx, bookId, true);
            await lockPayrollInTx(db, ctx.tenantId, bookId);
            const former = await postingMapInTx(db, ctx.tenantId, bookId);
            if (former && PAYROLL_POSTING_ROLES.every((role) => former[COLUMN[role]] === input.accounts[role])) {
                return { ...(await viewInTx(db, ctx, bookId, true)), replayed: true };
            }
            if ((former?.mapNumber ?? 0) !== input.expectedMapNumber) throw erpStaleVersion('posting map', await viewInTx(db, ctx, bookId, true));
            const known = await accountsInTx(db, ctx.tenantId, bookId, Object.values(input.accounts));
            for (const role of PAYROLL_POSTING_ROLES) {
                const a = known.get(input.accounts[role]);
                const field = `accounts.${role}`;
                if (!a) throw badRequest('That account is not in this book.', { reason: 'ERP_ACCOUNT_UNKNOWN', field });
                const refusal = accountRefusal(a);
                if (refusal !== null) {
                    throw new ConflictError('That account cannot take this part of the posting.', {
                        reason: 'ERP_POSTING_ACCOUNT_ROLE', field, accountCode: a.code, refusal,
                    });
                }
            }
            const mapNumber = input.expectedMapNumber + 1;
            const { WAGES_EXPENSE, EMPLOYER_CONTRIBUTIONS_EXPENSE, ...owed } = input.accounts;
            const made = await db.erpPayrollPostingMap.create({
                data: {
                    tenantId: ctx.tenantId, bookId, mapNumber, wagesExpenseAccountId: WAGES_EXPENSE,
                    contributionsExpenseAccountId: EMPLOYER_CONTRIBUTIONS_EXPENSE, netPayAccountId: owed.NET_PAY, incomeTaxAccountId: owed.INCOME_TAX,
                    stateInsuranceAccountId: owed.STATE_INSURANCE, supplementaryPensionAccountId: owed.SUPPLEMENTARY_PENSION,
                    professionalPensionAccountId: owed.PROFESSIONAL_PENSION, healthInsuranceAccountId: owed.HEALTH_INSURANCE,
                    netDeductionsAccountId: owed.NET_DEDUCTIONS, voucherTaxAccountId: owed.VOUCHER_TAX, preparedByUserId: actorId(ctx),
                },
                select: { id: true },
            });
            const view = await viewInTx(db, ctx, bookId, true);
            await logEvent(db, ctx, {
                action: 'ERP_PAYROLL_POSTING_MAP_SET', entityType: 'ErpPayrollPostingMap', entityId: made.id,
                detailsJson: { category: 'custom', event: 'erp_payroll_posting_map_set', bookId, mapNumber, accountIds: input.accounts, restricted: view.restricted },
            });
            return { ...view, replayed: false };
        }),
    );
}
