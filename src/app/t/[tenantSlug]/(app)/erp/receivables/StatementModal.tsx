'use client';

/** A customer's statement between two days (Inflect Business P31): what was owed at the start, what changed, and what is owed at the end. It is read here; nothing is sent. */
import { useState } from 'react';
import { formatDate } from '@inflect/ui/lib/format-date';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { ShadedRow } from '@/components/ui/shaded-row';
import { isZeroAmount } from '@/lib/erp/bank-ui';
import { customerStatementPath, statementStart, type StatementWire } from '@/lib/erp/collection-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { Facts } from '../_shared/RecordSheet';
import { DayField } from '../tax/fields';
import { useReceivableWords } from './use-receivable-words';

interface Props {
    bookId: string;
    customer: { id: string; name: string };
    today: string;
    onClose: () => void;
}

export function StatementModal({ bookId, customer, today, onClose }: Props) {
    const { t, amount } = useReceivableWords();
    const [from, setFrom] = useState(() => statementStart(today));
    const [to, setTo] = useState(today);
    const ordered = from !== '' && to !== '' && from <= to;
    const { data, error } = useTenantSWR<StatementWire>(ordered ? customerStatementPath(bookId, customer.id, from, to) : null);
    const title = t('erp.receivables.statement.title');
    return (
        <Modal showModal setShowModal={(next) => { if (!next) onClose(); }} title={title} description={customer.name} size="lg">
            <Modal.Header title={title} description={customer.name} />
            <Modal.Body>
                <div className="space-y-default" id="erp-statement">
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <DayField id="erp-statement-from" label={t('erp.receivables.statement.from')} value={from} onChange={setFrom} />
                        <DayField id="erp-statement-to" label={t('erp.receivables.statement.to')} value={to} onChange={setTo} before={from || undefined} />
                    </div>
                    {!ordered ? (
                        <p className="text-sm text-content-muted">{t('erp.receivables.statement.order')}</p>
                    ) : error ? (
                        <InlineNotice variant="error" id="erp-statement-error">{t('erp.inventory.loadFailed')}</InlineNotice>
                    ) : !data ? (
                        <p className="text-sm text-content-muted" role="status">{t('erp.inventory.loading')}</p>
                    ) : data.balances.length === 0 && data.lines.length === 0 ? (
                        <p className="text-sm text-content-muted">{t('erp.receivables.statement.empty')}</p>
                    ) : (
                        <>
                            {data.balances.map((b) => (
                                <Facts
                                    key={b.currency}
                                    id={`erp-statement-${b.currency}`}
                                    rows={[
                                        [t('erp.receivables.statement.opening'), amount(b.opening, b.currency)],
                                        [t('erp.receivables.statement.movement'), amount(b.movement, b.currency)],
                                        [t('erp.receivables.statement.closing'), <strong key="closing">{amount(b.closingBalance, b.currency)}</strong>],
                                        ...(isZeroAmount(b.disputed) ? [] : [[t('erp.receivables.statement.disputed'), amount(b.disputed, b.currency)] as const]),
                                    ]}
                                />
                            ))}
                            <ul className="space-y-tight" id="erp-statement-lines">
                                {data.lines.map((l) => (
                                    <ShadedRow as="li" key={l.id} className="flex flex-wrap items-baseline justify-between gap-compact text-sm">
                                        <span className="min-w-0">
                                            <span className="font-medium text-content-emphasis">{l.documentRef ?? t('erp.receivables.withoutReference')}</span>{' '}
                                            <span className="text-content-muted">{formatDate(l.entryDay)}</span>
                                        </span>
                                        <span className="tabular-nums">{amount(l.amount, l.currency)}</span>
                                        <span className="w-full text-xs text-content-muted">{t('erp.receivables.statement.stillOwed', { amount: amount(l.owed, l.currency) })}</span>
                                    </ShadedRow>
                                ))}
                            </ul>
                        </>
                    )}
                </div>
            </Modal.Body>
        </Modal>
    );
}
