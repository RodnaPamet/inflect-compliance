/**
 * Where a person lives and which account they named for benefits (Inflect
 * Business P24.2). The account is what they declared to НОИ on paper: it is
 * never filled in from the one their pay goes to, and it is typed and read
 * whole only by somebody who may see bank accounts.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest } from '@/lib/errors/types';
import type { BenefitAccount, BenefitDetails } from '@/lib/erp/benefits/contract';
import type { BenefitDetailsView, SaveBenefitDetailsInput } from '@/lib/erp/benefits/wire';
import { isValidIban, maskTail, normalizeIban } from '@/lib/erp/hr/identifiers';
import { erpStaleVersion } from '../../policy';
import { readEmploymentInTx, type EmploymentRecord } from '../employment-views';
import { assertNotOwnRecord, ownEmployeeIdsInTx } from '../own';
import { invalidField, readPayableEmploymentInTx } from '../payroll/setup';
import { holdsBankView, refuseHr } from '../policy';
import { actorId, lockEmploymentInTx, requireDay } from '../records';
import { assertBenefits, benefitDigest, mayBenefits, optionalText, readBenefits, requireText, writeBenefits } from './gate';
import { readBenefitDetailsInTx } from './sources';

const ENTITY = 'ErpInsuredPersonDetail';

function cleanAccount(a: BenefitAccount): BenefitAccount {
    const iban = normalizeIban(a.iban);
    if (!isValidIban(iban)) throw badRequest('This IBAN is not valid.', invalidField('account.iban'));
    const bic = a.bic.replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic)) throw badRequest('A BIC has 8 or 11 letters and digits.', invalidField('account.bic'));
    return {
        iban, bic, bank: requireText(a.bank, 'account.bank', 2, 120), declaredOn: requireDay(a.declaredOn, 'account.declaredOn'),
        filedBeforeOn: a.filedBeforeOn === null ? null : requireDay(a.filedBeforeOn, 'account.filedBeforeOn'),
    };
}

async function viewInTx(db: PrismaTx, ctx: RequestContext, e: EmploymentRecord): Promise<BenefitDetailsView> {
    const found = await readBenefitDetailsInTx(db, ctx.tenantId, e.id);
    const whole = holdsBankView(ctx);
    const account = found?.details.account ?? null;
    return {
        employmentId: e.id, version: found?.version ?? null, accountMasked: account !== null && !whole,
        details: found && { ...found.details, account: account && (whole ? account : { ...account, iban: maskTail(account.iban) }) },
        canChange: mayBenefits(ctx, 'manage') && e.status !== 'CANCELLED' && !(await ownEmployeeIdsInTx(db, ctx)).has(e.employeeId),
    };
}

/** What is recorded for benefits. The read goes on record when there is something to read. */
export async function readBenefitDetails(ctx: RequestContext, employmentId: string): Promise<BenefitDetailsView> {
    await assertBenefits(ctx, 'view', ENTITY);
    return readBenefits(ctx, async (db) => {
        const e = await readEmploymentInTx(db, ctx, employmentId);
        const view = await viewInTx(db, ctx, e);
        if (view.details !== null) {
            await logEvent(db, ctx, {
                action: 'ERP_BENEFIT_DETAILS_READ', entityType: 'ErpEmployment', entityId: e.id,
                detailsJson: { category: 'access', event: 'erp_benefit_details_read', accountShown: view.details.account !== null && !view.accountMasked },
            });
        }
        return view;
    });
}

export async function saveBenefitDetails(ctx: RequestContext, employmentId: string, input: SaveBenefitDetailsInput): Promise<BenefitDetailsView> {
    await assertBenefits(ctx, 'manage', ENTITY);
    await assertNotOwnRecord(ctx, 'employment', employmentId);
    if (input.account !== undefined && !holdsBankView(ctx)) await refuseHr(ctx, ENTITY, '-', 'ERP_BANK_VIEW_REQUIRED');
    const postcode = input.postcode.trim();
    if (!/^\d{4}$/.test(postcode)) throw badRequest('A postcode has four digits.', invalidField('postcode'));
    const insuredCode = input.insuredCode.trim();
    if (!/^\d{2}$/.test(insuredCode)) throw badRequest('The code for the kind of insured person has two digits.', invalidField('insuredCode'));
    const said = {
        address: requireText(input.address, 'address', 3, 100), postcode, city: requireText(input.city, 'city', 2, 50), municipality: requireText(input.municipality, 'municipality', 2, 30),
        district: requireText(input.district, 'district', 2, 30), phone: optionalText(input.phone, 'phone', 40),
        contactEmail: optionalText(input.contactEmail, 'contactEmail', 50), insuredCode,
    };
    const account = input.account ? cleanAccount(input.account) : input.account;
    return writeBenefits(ctx, async (db) => {
        await lockEmploymentInTx(db, ctx.tenantId, employmentId);
        const e = await readPayableEmploymentInTx(db, ctx, employmentId);
        const before = await readBenefitDetailsInTx(db, ctx.tenantId, e.id);
        const had = before?.details.account ?? null;
        const now = account === undefined ? had : account;
        const details: BenefitDetails = { ...said, account: now };
        const detailHash = benefitDigest('details', details);
        if (before && before.detailHash === detailHash && before.version === (input.expectedVersion ?? 0) + 1) return viewInTx(db, ctx, e);
        if ((before?.version ?? null) !== input.expectedVersion) throw erpStaleVersion('record', await viewInTx(db, ctx, e));
        const data = { insuredDetails: JSON.stringify(details), detailHash, updatedByUserId: actorId(ctx) };
        const saved = before
            ? await db.erpInsuredPersonDetail.update({ where: { id: before.id, version: before.version }, data: { ...data, version: before.version + 1 }, select: { id: true } })
            : await db.erpInsuredPersonDetail.create({ data: { ...data, tenantId: ctx.tenantId, employmentId: e.id, detailKind: 'BENEFIT' }, select: { id: true } });
        const accountChanged = benefitDigest('account-row', had) !== benefitDigest('account-row', now);
        await logEvent(db, ctx, {
            action: 'ERP_BENEFIT_DETAILS_SAVED', entityType: ENTITY, entityId: saved.id,
            detailsJson: { category: 'custom', event: 'erp_benefit_details_saved', accountChanged },
        });
        return viewInTx(db, ctx, e);
    });
}
