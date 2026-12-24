'use client';

/**
 * One account's ledger (Inflect Business P15.3b): per currency, the balance
 * brought forward, the debit and credit turnover of the window and the
 * closing balance; then every posted line with its running balance, a page
 * at a time. A line opens its journal.
 */
import { useCallback, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import type { getErpAccountLedger } from '@/app-layer/usecases/erp/ledger-reports';
import { apiGet } from '@/lib/api-client';
import { accountLedgerPath, ledgerAmountText, type Wire } from '@/lib/erp/ledger-ui';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import { AccountLedgerTable } from './AccountLedgerTable';

export type AccountLedgerWire = Wire<Awaited<ReturnType<typeof getErpAccountLedger>>>;
export type AccountLedgerItem = AccountLedgerWire['items'][number];

export function AccountLedgerClient({ ledger }: { ledger: AccountLedgerWire }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const { tenantSlug } = useTenantContext();
    const [items, setItems] = useState<AccountLedgerItem[]>(ledger.items);
    const [nextCursor, setNextCursor] = useState<string | null>(ledger.nextCursor);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const { account, window } = ledger;

    const showMore = useCallback(async () => {
        if (!nextCursor || !window) return;
        setLoadingMore(true);
        setMoreFailed(false);
        try {
            const page = await apiGet<AccountLedgerWire>(apiUrl(accountLedgerPath(account.id, window, nextCursor)));
            setItems((prev) => [...prev, ...page.items]);
            setNextCursor(page.nextCursor);
        } catch {
            setMoreFailed(true);
        } finally {
            setLoadingMore(false);
        }
    }, [nextCursor, window, apiUrl, account.id]);

    const title = `${account.code} ${account.label}`;
    const meta: MetaItem[] = window ? [{ label: t('erp.accountLedger.window'), value: t('erp.ledger.window', { from: window.from, to: window.to }) }] : [];
    const sided = (debit: string, credit: string, currency: string) =>
        debit !== '0.00'
            ? t('erp.accountLedger.debitSide', { amount: ledgerAmountText(debit, currency, locale) })
            : credit !== '0.00'
              ? t('erp.accountLedger.creditSide', { amount: ledgerAmountText(credit, currency, locale) })
              : '—';
    const ledgerHref = `/t/${tenantSlug}/erp/ledger?book=${account.bookId}${window ? `&from=${window.from}&to=${window.to}` : ''}`;

    return (
        <EntityDetailLayout
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.ledger.title'), href: ledgerHref }, { label: title }]}
            title={title}
            meta={meta.length ? <MetaStrip items={meta} /> : undefined}
        >
            <div className="space-y-section">
                <p className="text-sm text-content-muted">{t('erp.accountLedger.description')}</p>
                {ledger.currencies.map((c) => (
                    <section key={c.currency} className="space-y-default" aria-labelledby={`erp-account-ledger-${c.currency}`}>
                        <Heading level={2} id={`erp-account-ledger-${c.currency}`}>
                            {t('erp.accountLedger.currencySection', { currency: c.currency })}
                        </Heading>
                        <ShadedRow className="grid grid-cols-2 gap-default md:grid-cols-4">
                            <KPIStat size="sm" label={t('erp.accountLedger.broughtForward')} value={sided(c.openingDebit, c.openingCredit, c.currency)} data-testid={`erp-account-ledger-opening-${c.currency}`} />
                            <KPIStat size="sm" label={t('erp.accountLedger.turnoverDebit')} value={ledgerAmountText(c.debit, c.currency, locale)} data-testid={`erp-account-ledger-debit-${c.currency}`} />
                            <KPIStat size="sm" label={t('erp.accountLedger.turnoverCredit')} value={ledgerAmountText(c.credit, c.currency, locale)} data-testid={`erp-account-ledger-credit-${c.currency}`} />
                            <KPIStat size="sm" label={t('erp.accountLedger.closing')} value={sided(c.closingDebit, c.closingCredit, c.currency)} data-testid={`erp-account-ledger-closing-${c.currency}`} />
                        </ShadedRow>
                    </section>
                ))}
                {moreFailed && (
                    <InlineNotice variant="error" id="erp-account-ledger-error">
                        {t('erp.accountLedger.loadMoreFailed')}
                    </InlineNotice>
                )}
                <AccountLedgerTable items={items} />
                {nextCursor && (
                    <div className="flex justify-center">
                        <Button variant="secondary" onClick={() => void showMore()} loading={loadingMore} disabled={loadingMore} id="erp-account-ledger-more">
                            {t('erp.accountLedger.showMore')}
                        </Button>
                    </div>
                )}
            </div>
        </EntityDetailLayout>
    );
}
