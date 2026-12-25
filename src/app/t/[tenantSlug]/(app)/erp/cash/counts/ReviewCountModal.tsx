'use client';

/**
 * Review a cash count (Inflect Business P21). An exact count is accepted as
 * it is. A difference is accepted with a reason and the account it is booked
 * to, and the entry it makes is posted at once. Otherwise the box is counted
 * again. When the books moved since the count, the dialog says so and the
 * only way on is another count.
 */
import { useCallback, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { ERP_CASH_VARIANCE_CODES, type ErpCashVarianceCode } from '@/lib/erp/cash';
import { bankAmountText } from '@/lib/erp/bank-ui';
import { cashCountPath, cashReviewBody, fitsCounterSide, isBelowZero, type CashCountRow, type CashLedgerAccount, type CashReviewStep } from '@/lib/erp/cash-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { DialogError } from '../../bank/DialogError';
import { useCashAccounts } from '../cash-parts';

const RELOAD_REASONS: ReadonlySet<string> = new Set(['ERP_STALE_VERSION', 'ERP_CASH_COUNT_REVIEWED']);

export function ReviewCountModal({
    step,
    count,
    drawerAccountIds,
    onClose,
    onDone,
    onStale,
}: {
    step: CashReviewStep;
    count: CashCountRow;
    /** The accounts cash boxes are kept in: a difference is never booked to one. */
    drawerAccountIds: readonly string[];
    onClose: () => void;
    onDone: (step: CashReviewStep, count: CashCountRow) => void;
    onStale: () => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [code, setCode] = useState<ErpCashVarianceCode | ''>('');
    const [accountId, setAccountId] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const booksDifference = step === 'accept' && count.hasVariance;
    const drawers = drawerAccountIds.join(' ');
    const fits = useCallback(
        (a: CashLedgerAccount) => fitsCounterSide(a, { currency: count.currency, day: count.day, drawerAccountIds: drawers.split(' ') }),
        [count.currency, count.day, drawers],
    );
    const accounts = useCashAccounts(booksDifference ? count.bookId : null, fits);
    const codes: ComboboxOption[] = ERP_CASH_VARIANCE_CODES.map((c) => ({ value: c, label: t(`erp.cash.counts.varianceCode.${c}`) }));
    const money = (text: string) => bankAmountText(text, count.currency, locale);

    async function submit() {
        const request = cashReviewBody(step, count, { code, accountId });
        if (!request.ok) {
            setError(t(`erp.cash.counts.need.${request.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend<{ count: CashCountRow }>(apiUrl(`${cashCountPath(count.id)}/review`), request.body, t('erp.cash.common.failed'));
        setSaving(false);
        if (result.ok) onDone(step, result.body.count);
        else if (result.reason && RELOAD_REASONS.has(result.reason)) onStale();
        else if (result.reason === 'ERP_CASH_COUNT_MOVED' && typeof result.details?.expected === 'string' && typeof result.details.now === 'string') {
            setError(t('erp.cash.counts.moved', { expected: money(result.details.expected), now: money(result.details.now) }));
        } else setError(result.message);
    }

    const title = t(`erp.cash.counts.step.${step}.title`);
    const description = t(step === 'accept' && count.hasVariance ? 'erp.cash.counts.step.accept.descDifference' : `erp.cash.counts.step.${step}.desc`);
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <p className="text-sm text-content-default">
                        {!count.hasVariance
                            ? t('erp.cash.counts.summary.exact', { counted: money(count.counted) })
                            : t(isBelowZero(count.variance) ? 'erp.cash.counts.summary.missing' : 'erp.cash.counts.summary.over', {
                                  counted: money(count.counted),
                                  expected: money(count.expected),
                                  variance: money(count.variance.replace(/^-/, '')),
                              })}
                    </p>
                    {booksDifference && (
                        <>
                            <FormField label={t('erp.cash.counts.varianceReason')} required>
                                <Combobox
                                    hideSearch
                                    id="erp-cash-count-code"
                                    options={codes}
                                    selected={codes.find((o) => o.value === code) ?? null}
                                    setSelected={(o) => {
                                        setCode((o?.value ?? '') as ErpCashVarianceCode | '');
                                        setError(null);
                                    }}
                                    placeholder={t('erp.cash.common.chooseReason')}
                                    matchTriggerWidth
                                    buttonProps={{ className: 'w-full' }}
                                    caret
                                />
                            </FormField>
                            <FormField label={t('erp.cash.counts.varianceAccount')} description={t(`erp.cash.counts.varianceAccountDesc.${accounts.state}`)} required>
                                <Combobox
                                    id="erp-cash-count-account"
                                    options={accounts.options}
                                    selected={accounts.options?.find((o) => o.value === accountId) ?? null}
                                    setSelected={(o) => {
                                        setAccountId(o?.value ?? '');
                                        setError(null);
                                    }}
                                    placeholder={t('erp.cash.common.chooseAccount')}
                                    matchTriggerWidth
                                    buttonProps={{ className: 'w-full' }}
                                    caret
                                />
                            </FormField>
                        </>
                    )}
                </div>
            </Modal.Body>
            {error && <DialogError id="erp-cash-count-review-error">{error}</DialogError>}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.cash.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-cash-count-review-confirm">
                        {t(`erp.cash.counts.step.${step}.confirm`)}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
