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
import type { SalaryInstruction, SalaryInstructions } from '@/app-layer/usecases/erp/hr/payroll/instructions';
import type { PayRunView } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { ApiClientError } from '@/lib/api-client';
import { ledgerAmountText } from '@/lib/erp/ledger-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useHrSend, useHrT } from '../../use-hr-ui';
import { payRunPath } from '../payroll-ui';
import { personName } from './person-name';
import { WithdrawModal } from './WithdrawModal';

/** Who a notice is about, by the list the server puts them on. Each has its own title and sentence. */
const NOTICES = [
    { key: 'missingBank', list: 'missingBankDetails' },
    { key: 'withdrawFirst', list: 'withdrawFirst' },
    { key: 'recoveries', list: 'recoveries' },
    { key: 'laterRun', list: 'laterRun' },
] as const;

/** Who each notice names. Somebody whose payment is held back has a list of their own, which says why. */
function namedOn(list: SalaryInstructions, key: (typeof NOTICES)[number]['list']): readonly string[] {
    if (key !== 'withdrawFirst' && key !== 'recoveries') return list[key];
    const heldBack = new Set(list.notPayable.map((i) => i.employmentId));
    return list[key].filter((id) => !heldBack.has(id));
}

/** `onChanged` reads the run again: what it offers depends on the list. */
export function PaymentPanel({ run, onChanged }: { run: PayRunView; onChanged: () => void }) {
    const t = useHrT();
    const send = useHrSend();
    const [asked, setAsked] = useState(false);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const [withdrawing, setWithdrawing] = useState<string | null>(null);
    const path = `${payRunPath(run.id)}/instructions`;
    const { data: list, error, mutate } = useTenantSWR<SalaryInstructions>(asked ? path : null, { revalidateOnFocus: false, revalidateOnReconnect: false });
    const names = (ids: readonly string[]) => ids.map((id) => personName(run, id)).join(', ');
    const inHand = list ? ([...list.instructions, ...list.notPayable].find((i) => i.id === withdrawing) ?? null) : null;
    const onWithdraw = run.can.withdrawInstruction ? setWithdrawing : null;

    const complete = async () => {
        setBusy(true);
        const sent = await send(path, {});
        setProblem(sent.ok ? null : sent.message);
        await mutate();
        setBusy(false);
        onChanged();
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
                    {NOTICES.filter((n) => namedOn(list, n.list).length > 0).map((n) => (
                        <InlineNotice key={n.key} variant={n.key === 'laterRun' ? 'info' : 'warning'} id={`erp-payroll-payment-${n.key}`} title={t(`erp.payroll.payment.${n.key}Title`)}>
                            {t(`erp.payroll.payment.${n.key}`, { names: names(namedOn(list, n.list)) })}
                        </InlineNotice>
                    ))}
                    {list.notInstructed.length > 0 && (
                        <InlineNotice variant="warning" id="erp-payroll-payment-waiting" title={t('erp.payroll.payment.notInstructedTitle')}>
                            <p>{t('erp.payroll.payment.notInstructed', { names: names(list.notInstructed) })}</p>
                            {list.completedByAnother && <p id="erp-payroll-payment-another">{t('erp.payroll.payment.completedByAnother')}</p>}
                            {run.can.completeInstructions && (
                                <Button variant="secondary" size="sm" className="mt-2" disabled={busy} onClick={() => void complete()} id="erp-payroll-payment-complete">
                                    {t('erp.payroll.payment.complete')}
                                </Button>
                            )}
                        </InlineNotice>
                    )}
                    {list.instructions.length === 0 ? (
                        <p className="text-sm text-content-muted">{t('erp.payroll.payment.nothingToPay')}</p>
                    ) : (
                        <InstructionList id="erp-payroll-payment-list" title={t('erp.payroll.payment.listTitle')} items={list.instructions} currency={list.currency} onWithdraw={onWithdraw} />
                    )}
                    {list.notPayable.length > 0 && (
                        <>
                            <InlineNotice variant="warning" id="erp-payroll-payment-held" title={t('erp.payroll.payment.notPayableTitle')}>
                                {t('erp.payroll.payment.notPayable')}
                            </InlineNotice>
                            <InstructionList id="erp-payroll-payment-held-list" title={t('erp.payroll.payment.notPayableList')} items={list.notPayable} currency={list.currency} onWithdraw={onWithdraw} />
                        </>
                    )}
                    <WithdrawnList run={run} withdrawn={list.withdrawn} />
                </>
            )}
            {withdrawing && list && (
                <WithdrawModal
                    key={withdrawing}
                    runId={run.id}
                    currency={list.currency}
                    instruction={inHand}
                    onClose={() => setWithdrawing(null)}
                    onReread={() => void mutate()}
                    onDone={() => {
                        setWithdrawing(null);
                        void mutate();
                        onChanged();
                    }}
                />
            )}
        </section>
    );
}

interface InstructionListProps {
    id: string;
    title: string;
    items: readonly SalaryInstruction[];
    currency: string;
    onWithdraw: ((id: string) => void) | null;
}

function InstructionList({ id, title, items, currency, onWithdraw }: InstructionListProps) {
    const t = useHrT();
    const locale = useLocale();
    return (
        <div className="space-y-tight">
            <Heading level={3}>{title}</Heading>
            <ul className="divide-y divide-border-subtle" id={id}>
                {items.map((i) => (
                    <li key={i.instructionKey} className="flex flex-wrap items-center justify-between gap-tight py-2 text-sm">
                        <span className="min-w-0">
                            <span className="break-words font-medium text-content-default">{i.payee}</span>
                            <span className="block break-all text-xs text-content-muted">{i.iban}</span>
                            <span className="block text-xs text-content-muted">{t('erp.payroll.payment.payOn', { day: formatDate(i.payOn) })}</span>
                            {i.accountChangedSinceApproval && (
                                <span className="block text-xs text-content-warning" data-account-changed={i.employmentId}>
                                    {t('erp.payroll.payment.accountChanged')}
                                </span>
                            )}
                        </span>
                        <span className="flex shrink-0 items-center gap-compact">
                            <span className="tabular-nums">{ledgerAmountText(i.amount, currency, locale)}</span>
                            {onWithdraw && (
                                <Button variant="ghost" size="sm" onClick={() => onWithdraw(i.id)} aria-label={t('erp.payroll.withdraw.openAria', { name: i.payee })}>
                                    {t('erp.payroll.withdraw.open')}
                                </Button>
                            )}
                        </span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

function WithdrawnList({ run, withdrawn }: { run: PayRunView; withdrawn: SalaryInstructions['withdrawn'] }) {
    const t = useHrT();
    if (withdrawn.length === 0) return null;
    return (
        <div className="space-y-tight">
            <Heading level={3}>{t('erp.payroll.payment.withdrawnTitle')}</Heading>
            <ul className="divide-y divide-border-subtle" id="erp-payroll-payment-withdrawn">
                {withdrawn.map((w) => (
                    <li key={w.instructionKey} className="py-2 text-sm">
                        <span className="break-words text-content-default">{personName(run, w.employmentId)}</span>
                        <span className="block text-xs text-content-muted">
                            {t('erp.payroll.payment.withdrawnOn', { day: formatDate(w.withdrawnAt), reason: t(`erp.payroll.withdraw.code.${w.withdrawalCode}`) })}
                        </span>
                    </li>
                ))}
            </ul>
        </div>
    );
}
