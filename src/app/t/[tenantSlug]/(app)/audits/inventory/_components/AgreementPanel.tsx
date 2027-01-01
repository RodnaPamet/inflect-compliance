'use client';

/**
 * DOES THE LIST AGREE WITH THE ACCOUNTS? (Infleqt Audit 7a.) The list's total, the
 * balance the auditor read in the client's trial balance, and the difference, with
 * its sign and in words. It is never hidden and stops nothing. Until a balance is
 * recorded the panel says that the list is not agreed, and a total with rows
 * missing from it agrees with nothing yet, whatever the figures say.
 *
 * Once there is a record, where it is from is folded away: whoever comes back to
 * look an item up has the three figures and then the items.
 */
import { Fragment, type ReactNode } from 'react';
import { Scale } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { KPIStat } from '@/components/ui/metric';
import type { StockListView } from '@/app-layer/usecases/audit-inventory';
import type { LedgerBalanceView } from '@/app-layer/usecases/audit-inventory-ledger';
import { agreementOf, balanceOf, differenceOf } from '@/lib/audit-inventory/ledger';
import { isRaisableBalance, type FollowUpKind } from '@/lib/audit-inventory/follow-ups';

import { RequestsReopened } from '../../datasets/_components/RequestReopenedNotice';
import { RaisedMark, type FollowUpAsk, type FollowUps } from './follow-ups';

import { useInventoryWords, type InventoryWords } from './inventory-ui';

/** The difference in words: what is lower than what, or that the two agree. */
export function differenceText({ t, money }: Pick<InventoryWords, 't' | 'money'>, { listTotal, balance, currency, missing }: { listTotal: string; balance: string; currency: string; missing: number }): string {
    const agreement = agreementOf(listTotal, balance);
    if (agreement !== null) return missing > 0 ? t('ledger.equalSoFar', { count: missing }) : t(agreement === 'WHOLE' ? 'ledger.agrees' : 'ledger.agreesRounded');
    const difference = differenceOf([listTotal], balance);
    return difference.startsWith('-') ? t('ledger.listLower', { amount: money(difference.slice(1), currency) }) : t('ledger.listHigher', { amount: money(difference, currency) });
}

interface Props {
    tenantSlug: string;
    mayImport: boolean;
    list: StockListView;
    balances: readonly LedgerBalanceView[] | undefined;
    failed: boolean;
    mayRecord: boolean;
    onRecord: () => void;
    /** Show the items without a value; undefined where they cannot be read. */
    onShowMissing: (() => void) | undefined;
    /** What was raised in the audit, and the dialog: given to whoever may raise a finding or ask the client (7f). */
    raise?: { followUps: FollowUps; onAsk: (kind: FollowUpKind, ask: FollowUpAsk) => void };
}

export function AgreementPanel({ tenantSlug, mayImport, list, balances, failed, mayRecord, onRecord, onShowMissing, raise }: Props) {
    const words = useInventoryWords();
    const { t, tData, money, moment } = words;
    const tActs = useTranslations('auditInventoryExceptionLinks');
    if (list.total === null || list.currency === null) {
        return (
            <p className="text-sm text-content-muted" id="inventory-no-total">
                {t('ledger.withoutTotal')}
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
    const recordButton: ReactNode = balances && mayRecord && (
        <Button variant="secondary" size="sm" icon={<Scale />} onClick={onRecord} id="inventory-record-balance">
            {record ? t('ledger.correct') : t('ledger.record')}
        </Button>
    );
    // A difference, or rows without a value, of the latest record only: an earlier one was corrected.
    const raisable = record !== null && isRaisableBalance({ listTotal: record.listTotal, balance: record.balance, linesWithoutValue: missing });
    const raised = record && raise ? raise.followUps.of({ source: 'LEDGER', balanceId: record.id }) : [];
    const ask = (kind: FollowUpKind) => {
        if (!record || !raise) return;
        const line = `${t('ledger.listTotal')} ${money(record.listTotal, record.currency)}, ${t('ledger.balance')} ${money(record.balance, record.currency)}: ${differenceText(words, { listTotal: record.listTotal, balance: record.balance, currency: record.currency, missing })}`;
        raise.onAsk(kind, { source: 'LEDGER', balanceId: record.id, rows: [{ line }] });
    };
    const raisedAs = (kind: FollowUpKind) => raised.some((one) => one.kind === kind);
    return (
        <section className="space-y-compact rounded-lg border border-border-subtle p-4" aria-label={t('ledger.title')} id="inventory-ledger">
            <div className="grid grid-cols-1 gap-compact sm:grid-cols-3 wrap-anywhere">
                <KPIStat size="sm" id="inventory-list-total" label={several ? t('ledger.listsTotal', { count: record.lists.length }) : t('ledger.listTotal')} value={money(total, list.currency)} />
                <KPIStat size="sm" id="inventory-balance" label={t('ledger.balance')} value={record ? money(record.balance, record.currency) : <span className="text-base text-content-muted">{failed ? tData('loadFailed') : balances ? t('ledger.notAgreed') : '…'}</span>} />
                {record && (
                    <KPIStat
                        size="sm"
                        id="inventory-difference"
                        label={t('ledger.difference')}
                        value={money(record.difference, record.currency)}
                        tone={missing === 0 && agreementOf(record.listTotal, record.balance) !== null ? 'success' : 'attention'}
                        description={differenceText(words, { listTotal: record.listTotal, balance: record.balance, currency: record.currency, missing })}
                    />
                )}
            </div>
            {/* The list on the page says its own above. */}
            <RequestsReopened tenantSlug={tenantSlug} reopened={record?.requestsReopened.filter(({ dataset }) => dataset.id !== list.id) ?? []} mayImport={mayImport} />
            {missing > 0 && (
                <div className="flex flex-wrap items-center gap-x-compact gap-y-1 text-sm text-content-warning" id="inventory-total-not-whole">
                    <span>{t('ledger.notWhole', { count: missing })}</span>
                    {onShowMissing && list.linesWithoutValue > 0 && (
                        <Button variant="secondary" size="sm" onClick={onShowMissing} id="inventory-show-missing">
                            {t('ledger.showMissing')}
                        </Button>
                    )}
                </div>
            )}
            {raisable && raise && (
                <div className="flex flex-wrap items-center gap-compact" id="inventory-ledger-follow-up">
                    {!raisedAs('FINDING') && (
                        <Button variant="secondary" size="sm" onClick={() => ask('FINDING')} id="inventory-ledger-raise-finding">
                            {tActs('raiseFinding')}
                        </Button>
                    )}
                    {!raisedAs('REQUEST') && (
                        <Button variant="secondary" size="sm" onClick={() => ask('REQUEST')} id="inventory-ledger-ask-client">
                            {tActs('askClient')}
                        </Button>
                    )}
                    <RaisedMark raised={raised} />
                </div>
            )}
            {record === null && recordButton}
            {record && (
                <Accordion type="single" collapsible>
                    <AccordionItem value="from" density="flush">
                        <AccordionTrigger size="sm" id="inventory-balance-details" className="min-h-11">
                            <span className="text-left">{t('ledger.details')}</span>
                        </AccordionTrigger>
                        <AccordionContent size="sm">
                            <div className="space-y-compact text-sm text-content-muted wrap-anywhere">
                                <div className="space-y-tight" id="inventory-balance-from">
                                    <p>{t('ledger.from', { accounts: record.accounts, source: record.readFrom })}</p>
                                    {record.note && <p className="whitespace-pre-wrap text-content-default">{record.note}</p>}
                                    {several && (
                                        <p>
                                            {t('ledger.covers')}{' '}
                                            {record.lists.map(({ datasetId, label, total: its, linesWithoutValue, deleted }, i) => (
                                                <Fragment key={datasetId}>
                                                    {i > 0 && '; '}
                                                    {label}: {money(its, record.currency)}
                                                    {linesWithoutValue > 0 && ` (${t('ledger.rowsMissing', { count: linesWithoutValue })})`}
                                                    {deleted && ` (${t('ledger.listDeleted')})`}
                                                </Fragment>
                                            ))}
                                        </p>
                                    )}
                                    <p>{recordedBy(record)}</p>
                                </div>
                                {recordButton}
                                {earlier.length > 0 && (
                                    <div className="space-y-tight" id="inventory-earlier-balances">
                                        <p className="font-medium text-content-default">{t('ledger.earlier', { count: earlier.length })}</p>
                                        <ul className="space-y-tight">
                                            {earlier.map((balance) => (
                                                <li key={balance.id}>
                                                    {money(balance.balance, balance.currency)}. {t('ledger.from', { accounts: balance.accounts, source: balance.readFrom })} {recordedBy(balance)}
                                                    {balance.note && <span className="block whitespace-pre-wrap">{balance.note}</span>}
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                )}
                            </div>
                        </AccordionContent>
                    </AccordionItem>
                </Accordion>
            )}
        </section>
    );
}
