'use client';

/** What was approved, or why the bill was not, and where its posting is. */
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';
import { InlineNotice } from '@/components/ui/inline-notice';
import { inEuro, needsRate, type BillTaxToCost, type BillWire } from '@/lib/erp/bills-ui';
import { storedBillLines } from '@/lib/erp/pricing';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Facts, SheetSection } from '../../_shared/RecordSheet';
import { documentVatRows } from '../../_shared/VatCheckLine';
import { useErpT, useMemberName } from '../../_shared/use-erp-ui';
import { salesMoneyText } from '../../sales-orders/sales-orders-ui';

export function BillFacts({ bill, taxToCost, canPost }: { bill: BillWire; taxToCost: BillTaxToCost; canPost: boolean }) {
    const t = useErpT();
    const locale = useLocale();
    const href = useTenantHref();
    const former = t('erp.bills.detail.formerMember');
    const nameOf = useMemberName(former);
    const decided = t('erp.bills.detail.decided', { name: nameOf(bill.decidedByUserId) ?? former, day: bill.decidedAt ? formatDate(bill.decidedAt) : '—' });

    if (bill.status === 'REJECTED') {
        return (
            <InlineNotice variant="info" id="erp-bill-rejected" title={t(`erp.bills.reject.code.${bill.rejectCode}`)}>
                {decided}
            </InlineNotice>
        );
    }
    const currency = bill.currency ?? 'EUR';
    const money = (minor: number | null) => (minor === null ? '—' : salesMoneyText(minor, currency, locale));
    const lines = storedBillLines(bill.linesJson);
    const euro = bill.grossMinor === null || currency === 'EUR' ? null : inEuro(bill.grossMinor, currency, bill.eurRate ?? '');
    const rows: Array<readonly [string, React.ReactNode]> = [
        [t('erp.bills.field.billNumber'), bill.billNumber],
        [t('erp.bills.field.documentDay'), bill.documentDay ? formatDate(bill.documentDay) : null],
        [t('erp.bills.field.dueDay'), bill.dueDay ? formatDate(bill.dueDay) : null],
        ...lines.map((l, i) => [t('erp.bills.detail.netAt', { rate: l.vatRateBp / 100, row: i + 1 }), money(l.netMinor)] as const),
        [t('erp.bills.review.vat'), money(bill.vatMinor)],
        [t('erp.bills.field.total'), money(bill.grossMinor)],
    ];
    if (euro !== null) rows.push([t('erp.bills.review.inEuro'), salesMoneyText(euro, 'EUR', locale)]);
    if (needsRate(currency) && bill.eurRate) {
        rows.push([t('erp.bills.detail.rate'), t('erp.bills.detail.rateValue', { rate: bill.eurRate, currency, day: bill.eurRateDay ? formatDate(bill.eurRateDay) : '—' })]);
        rows.push([t('erp.rates.source'), t(`erp.rates.from.${bill.eurRateSource === 'ECB' ? 'ECB' : 'TYPED'}`)]);
    }
    rows.push(...documentVatRows(t, bill.vatCheck ?? null, 'approval'));
    rows.push(
        [t('erp.bills.field.iban'), bill.payeeIbanTail ? `…${bill.payeeIbanTail}` : null],
        [t('erp.bills.field.expenseAccountCode'), bill.expenseAccountCode],
        [t('erp.bills.detail.approvedBy'), decided],
        [
            t('erp.bills.col.posted'),
            bill.journalId ? (
                <Link href={href(`/erp/journals/${bill.journalId}`)} prefetch={false} className="text-content-emphasis underline" id="erp-bill-journal">
                    {t('erp.bills.detail.openJournal')}
                </Link>
            ) : (
                t('erp.bills.notPosted')
            ),
        ],
    );
    if ('journalId' in taxToCost) {
        rows.push([
            t('erp.bills.moveTax.fact'),
            <Link key="move" href={href(`/erp/journals/${taxToCost.journalId}`)} prefetch={false} className="text-content-emphasis underline" id="erp-bill-tax-journal">
                {salesMoneyText(taxToCost.amountMinor, taxToCost.currency, locale)}
            </Link>,
        ]);
    }
    return (
        <SheetSection id="erp-bill-facts" title={t('erp.bills.detail.facts')} hint={canPost ? t('erp.bills.detail.nextPost') : undefined}>
            <Facts rows={rows} />
        </SheetSection>
    );
}
