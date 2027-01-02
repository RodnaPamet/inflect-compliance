'use client';

/** A pay run against the month before, its corrections included: the totals, then each person whose pay moved (Inflect Business P23). */
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { cardVariants } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';
import type { PayRunComparison, PayRunView } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { AmountRows } from '../AmountRows';
import { monthInText, payRunPath } from '../payroll-ui';
import { LineChanges, TOTAL_ROWS, totalOf } from '../PayslipBody';
import { usePayrollWords } from '../use-payroll';

export function ChangesPanel({ run }: { run: PayRunView }) {
    const { t, amount, difference } = usePayrollWords();
    const { data, error } = useTenantSWR<PayRunComparison>(`${payRunPath(run.id)}/comparison`);
    if (!data)
        return (
            <p className="text-sm text-content-muted" role="status">
                {t(error ? 'erp.hr.common.loadFailed' : 'erp.hr.common.loading')}
            </p>
        );
    const movedText = ({ previous, now }: PayRunComparison['people'][number]) => {
        if (!previous) return t('erp.payroll.changes.joined');
        if (!now) return t('erp.payroll.changes.left');
        const net = now.netPayMinor - previous.netPayMinor;
        return net === 0 ? t('erp.payroll.changes.netSame') : t('erp.payroll.changes.net', { amount: difference(net) });
    };
    const moved = data.people.filter((p) => p.lines.length > 0);
    return (
        <div className="space-y-default" id="erp-payroll-changes">
            <section className={cn(cardVariants(), 'space-y-compact')} aria-labelledby="erp-payroll-changes-heading">
                <Heading level={2} id="erp-payroll-changes-heading">
                    {t('erp.payroll.changes.title', { month: monthInText(data.previousPeriodCode) })}
                </Heading>
                <AmountRows
                    id="erp-payroll-changes-totals"
                    rows={TOTAL_ROWS.filter((key) => totalOf(data.now, key) !== 0 || totalOf(data.previous, key) !== 0).map((key) => ({
                        id: key,
                        label: t(`erp.payroll.total.${key}`),
                        hint: t('erp.payroll.change.fromTo', { before: amount(totalOf(data.previous, key)), now: amount(totalOf(data.now, key)) }),
                        value: difference(totalOf(data.now, key) - totalOf(data.previous, key)),
                    }))}
                />
            </section>
            <section className={cn(cardVariants(), 'space-y-compact')} aria-labelledby="erp-payroll-changes-people-heading">
                <Heading level={2} id="erp-payroll-changes-people-heading">
                    {t('erp.payroll.changes.people')}
                </Heading>
                <p className="text-sm text-content-muted">{t('erp.payroll.changes.peopleHint', { moved: moved.length, all: data.people.length })}</p>
                {moved.length > 0 && (
                    <Accordion type="multiple">
                        {moved.map((p) => (
                            <AccordionItem key={p.employmentId} value={p.employmentId} density="compact">
                                <AccordionTrigger size="sm">
                                    <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-tight pr-2 text-left">
                                        <span className="break-words">{p.name ?? p.employmentNumber}</span>
                                        <span className="text-xs text-content-muted">
                                            {movedText(p)}
                                        </span>
                                    </span>
                                </AccordionTrigger>
                                <AccordionContent size="sm">
                                    <LineChanges lines={p.lines} />
                                </AccordionContent>
                            </AccordionItem>
                        ))}
                    </Accordion>
                )}
            </section>
        </div>
    );
}
