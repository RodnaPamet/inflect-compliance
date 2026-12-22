'use client';

/**
 * The payment list of an approved pay run (Inflect Business P23): who is owed
 * net pay, on which account and when. It names bank accounts, so it is read
 * only when somebody asks. Inflect sends nothing to a bank.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import type { SalaryInstructions } from '@/app-layer/usecases/erp/hr/payroll/instructions';
import type { PayRunView } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { ApiClientError } from '@/lib/api-client';
import { ledgerAmountText } from '@/lib/erp/ledger-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useHrSend, useHrT } from '../../use-hr-ui';
import { payRunPath } from '../payroll-ui';
import { personName } from './person-name';

export function PaymentPanel({ run, mayComplete }: { run: PayRunView; mayComplete: boolean }) {
    const t = useHrT();
    const locale = useLocale();
    const send = useHrSend();
    const [asked, setAsked] = useState(false);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const path = `${payRunPath(run.id)}/instructions`;
    const { data: list, error, mutate } = useTenantSWR<SalaryInstructions>(asked ? path : null, { revalidateOnFocus: false, revalidateOnReconnect: false });
    const names = (ids: readonly string[]) => ids.map((id) => personName(run, id)).join(', ');

    const complete = async () => {
        setBusy(true);
        const sent = await send(path, {});
        setProblem(sent.ok ? null : sent.message);
        setBusy(false);
        await mutate();
    };

    return (
        <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby="erp-payroll-payment-heading">
            <div className="space-y-tight">
                <Heading level={2} id="erp-payroll-payment-heading">
                    {t('erp.payroll.payment.title')}
                </Heading>
                <p className="text-sm text-content-muted">{t('erp.payroll.payment.hint')}</p>
            </div>
            {!asked && (
                <Button variant="secondary" size="sm" onClick={() => setAsked(true)} id="erp-payroll-payment-show">
                    {t('erp.payroll.payment.show')}
                </Button>
            )}
            {asked && !list && !error && (
                <p className="text-sm text-content-muted" role="status">
                    {t('erp.hr.common.loading')}
                </p>
            )}
            {error && !list && (
                <InlineNotice variant="error" id="erp-payroll-payment-failed">
                    {(error instanceof ApiClientError && error.reason) || t('erp.hr.common.loadFailed')}
                </InlineNotice>
            )}
            {problem && <InlineNotice variant="error">{problem}</InlineNotice>}
            {list && (
                <>
                    {list.missingBankDetails.length > 0 && (
                        <InlineNotice variant="warning" id="erp-payroll-payment-missing" title={t('erp.payroll.payment.missingBankTitle')}>
                            {t('erp.payroll.payment.missingBank', { names: names(list.missingBankDetails) })}
                        </InlineNotice>
                    )}
                    {list.notInstructed.length > 0 && (
                        <InlineNotice variant="warning" id="erp-payroll-payment-waiting" title={t('erp.payroll.payment.notInstructedTitle')}>
                            <p>{t('erp.payroll.payment.notInstructed', { names: names(list.notInstructed) })}</p>
                            {mayComplete && (
                                <Button variant="secondary" size="sm" className="mt-2" disabled={busy} onClick={() => void complete()} id="erp-payroll-payment-complete">
                                    {t('erp.payroll.payment.complete')}
                                </Button>
                            )}
                        </InlineNotice>
                    )}
                    {list.recoveries.length > 0 && (
                        <InlineNotice variant="warning" title={t('erp.payroll.payment.recoveriesTitle')}>
                            {t('erp.payroll.payment.recoveries', { names: names(list.recoveries) })}
                        </InlineNotice>
                    )}
                    {list.instructions.length === 0 ? (
                        <p className="text-sm text-content-muted">{t('erp.payroll.payment.nothingToPay')}</p>
                    ) : (
                        <ul className="divide-y divide-border-subtle" id="erp-payroll-payment-list">
                            {list.instructions.map((i) => (
                                <li key={i.instructionKey} className="flex flex-wrap items-baseline justify-between gap-tight py-2 text-sm">
                                    <span className="min-w-0">
                                        <span className="break-words font-medium text-content-default">{i.payee}</span>
                                        <span className="block break-all text-xs text-content-muted">{i.iban}</span>
                                        <span className="block text-xs text-content-muted">{t('erp.payroll.payment.payOn', { day: formatDate(i.payOn) })}</span>
                                    </span>
                                    <span className="shrink-0 tabular-nums">{ledgerAmountText(i.amount, list.currency, locale)}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </>
            )}
        </section>
    );
}
