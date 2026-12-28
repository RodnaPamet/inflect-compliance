'use client';

/**
 * DOES THE LIST AGREE WITH THE ACCOUNTS? (Infleqt Audit 7a.) The list's total, the
 * balance the auditor read in the client's trial balance, and the difference, with
 * its sign and in words. It is never hidden and stops nothing. Until a balance is
 * recorded the panel says that the list is not agreed.
 */
import { Fragment } from 'react';
import { Scale } from 'lucide-react';

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { KPIStat } from '@/components/ui/metric';
import type { StockListView } from '@/app-layer/usecases/audit-inventory';
import type { LedgerBalanceView } from '@/app-layer/usecases/audit-inventory-ledger';
import { balanceOf } from '@/lib/audit-inventory/ledger';

import { useInventoryWords, type InventoryWords } from './inventory-ui';

/** The difference in words: what is lower than what. */
export function differenceText({ t, money }: Pick<InventoryWords, 't' | 'money'>, difference: string, currency: string): string {
    if (difference === '0') return t('ledger.agrees');
    return difference.startsWith('-') ? t('ledger.listLower', { amount: money(difference.slice(1), currency) }) : t('ledger.listHigher', { amount: money(difference, currency) });
}

export function AgreementPanel({ list, balances, failed, mayRecord, onRecord }: { list: StockListView; balances: readonly LedgerBalanceView[] | undefined; failed: boolean; mayRecord: boolean; onRecord: () => void }) {
    const words = useInventoryWords();
    const { t, tData, money, moment, number } = words;
    if (list.total === null || list.currency === null) {
        return (
            <p className="text-sm text-content-muted" id="inventory-no-total">
                {t('ledger.noTotal')}
            </p>
        );
    }
    const record = balances ? balanceOf(list, balances) : null;
    const earlier = balances?.filter((balance) => balance !== record && balance.lists.some(({ contentHash }) => contentHash === list.contentHash)) ?? [];
    const several = record !== null && record.lists.length > 1;
    // What stood beside the balance that day, of every list it covers.
    const total = record ? record.listTotal : list.total;
    const missing = record ? record.lists.reduce((sum, { linesWithoutValue }) => sum + linesWithoutValue, 0) : list.linesWithoutValue;
    const recordedBy = (balance: LedgerBalanceView) => t('ledger.recordedBy', { name: balance.recordedBy.name ?? tData('someone'), date: moment(balance.recordedAt) });
    return (
        <section className="space-y-default rounded-lg border border-border-subtle p-4" aria-label={t('ledger.title')} id="inventory-ledger">
            <div className="grid grid-cols-1 gap-default sm:grid-cols-3 wrap-anywhere">
                <KPIStat size="sm" id="inventory-list-total" label={several ? t('ledger.listsTotal', { count: record.lists.length }) : t('ledger.listTotal')} value={money(total, list.currency)} />
                <KPIStat size="sm" id="inventory-balance" label={t('ledger.balance')} value={record ? money(record.balance, record.currency) : <span className="text-base text-content-muted">{failed ? tData('loadFailed') : balances ? t('ledger.notAgreed') : '…'}</span>} />
                {record && (
                    <KPIStat
                        size="sm"
                        id="inventory-difference"
                        label={t('ledger.difference')}
                        value={money(record.difference, record.currency)}
                        tone={record.difference === '0' ? 'success' : 'attention'}
                        description={differenceText(words, record.difference, record.currency)}
                    />
                )}
            </div>
            {missing > 0 && (
                <p className="text-sm text-content-warning" id="inventory-total-not-whole">
                    {t('ledger.notWhole', { count: missing })}
                </p>
            )}
            {record && (
                <div className="space-y-tight text-sm text-content-muted" id="inventory-balance-from">
                    <p>{t('ledger.from', { accounts: record.accounts, source: record.readFrom })}</p>
                    {record.note && <p className="whitespace-pre-wrap text-content-default">{record.note}</p>}
                    {several && (
                        <p>
                            {t('ledger.covers')}{' '}
                            {record.lists.map(({ datasetId, label, total: its, deleted }, i) => (
                                <Fragment key={datasetId}>
                                    {i > 0 && '; '}
                                    {label}: {money(its, record.currency)}
                                    {deleted && ` (${t('ledger.listDeleted')})`}
                                </Fragment>
                            ))}
                        </p>
                    )}
                    <p>{recordedBy(record)}</p>
                </div>
            )}
            {balances && mayRecord && (
                <Button variant={record ? 'secondary' : 'primary'} size="sm" icon={<Scale />} onClick={onRecord} id="inventory-record-balance">
                    {record ? t('ledger.correct') : t('ledger.record')}
                </Button>
            )}
            {earlier.length > 0 && (
                <Accordion type="single" collapsible>
                    <AccordionItem value="earlier" density="flush">
                        <AccordionTrigger size="sm" id="inventory-earlier-balances">
                            {t('ledger.earlier', { count: number(earlier.length) })}
                        </AccordionTrigger>
                        <AccordionContent size="sm">
                            <ul className="space-y-tight pt-2 text-sm text-content-muted">
                                {earlier.map((balance) => (
                                    <li key={balance.id}>
                                        {money(balance.balance, balance.currency)}. {t('ledger.from', { accounts: balance.accounts, source: balance.readFrom })} {recordedBy(balance)}
                                        {balance.note && <span className="block whitespace-pre-wrap">{balance.note}</span>}
                                    </li>
                                ))}
                            </ul>
                        </AccordionContent>
                    </AccordionItem>
                </Accordion>
            )}
        </section>
    );
}
