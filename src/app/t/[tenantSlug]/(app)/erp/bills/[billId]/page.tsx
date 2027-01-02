import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBillTaxToCost } from '@/app-layer/usecases/erp/bill-tax-to-cost';
import { getErpBook } from '@/app-layer/usecases/erp/books';
import { listErpAccounts } from '@/app-layer/usecases/erp/ledger-accounts';
import { holdsErpKey, isErpPerson } from '@/app-layer/usecases/erp/policy';
import { getErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { NotFoundError } from '@/lib/errors/types';
import type { BillAccounts, BillCan } from '@/lib/erp/bills-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { BillClient } from './BillClient';

export const dynamic = 'force-dynamic';

const NO_ACCOUNTS: BillAccounts = { expense: [], payable: [], vat: [] };

/**
 * One supplier bill (ERP): its file, and the step it waits for. What is
 * offered (`can`) is what the server takes from this person now: whoever
 * uploaded a bill never approves it, and only an approved one is posted or
 * gets a protocol. A bill of another workspace is a 404 here as in the API.
 */
export default async function ErpBillPage({ params }: { params: Promise<{ tenantSlug: string; billId: string }> }) {
    const { tenantSlug, billId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    let bill;
    try {
        bill = await getErpSupplierBill(ctx, billId);
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        throw err;
    }
    const [book, taxToCost] = await Promise.all([getErpBook(ctx, bill.bookId), getErpBillTaxToCost(ctx, bill.id)]);
    const person = isErpPerson(ctx);
    const manage = person && holdsErpKey(ctx, 'accounting_manage');
    const waiting = bill.status === 'CAPTURED';
    const mayApprove = waiting && person && holdsErpKey(ctx, 'accounting_approve');
    const own = bill.uploadedByUserId === ctx.userId;
    const open = book.status === 'OPEN';
    const can: BillCan = {
        approve: mayApprove && !own,
        ownUpload: mayApprove && own,
        reject: waiting && manage,
        post: open && manage && bill.status === 'APPROVED' && bill.journalId === null,
        moveTax: open && manage && taxToCost.state === 'READY',
        protocol: open && manage && bill.needsProtocol,
    };

    const options = async (controlKind: 'NONE' | 'PAYABLE' | 'VAT') =>
        (await listErpAccounts(ctx, book.id, { kind: 'POSTING', controlKind })).items.map((a) => ({ value: a.code, label: `${a.code} · ${a.label}` }));
    let accounts = NO_ACCOUNTS;
    if (can.approve || can.moveTax) accounts = { ...NO_ACCOUNTS, expense: await options('NONE') };
    else if (can.post) {
        const [payable, vat] = await Promise.all([options('PAYABLE'), options('VAT')]);
        accounts = { ...NO_ACCOUNTS, payable, vat };
    }
    return (
        <BillClient
            // A step changes the version: the forms then start again from the bill as it stands.
            key={bill.version}
            bill={toWire(bill)}
            can={can}
            taxToCost={taxToCost}
            accounts={accounts}
            today={new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date())}
        />
    );
}
