'use client';

/** The checks a pay run passed or failed, and calculating it again from what it stored (Inflect Business P23). */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { PayRunView } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import type { PayRunVerification } from '@/app-layer/usecases/erp/hr/payroll/verify';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { payRunPath } from '../payroll-ui';
import { usePayrollWords } from '../use-payroll';
import { personName } from './person-name';

export function ChecksPanel({ run }: { run: PayRunView }) {
    const { t, difference } = usePayrollWords();
    const [asked, setAsked] = useState(false);
    const { data: again, error, isValidating, mutate } = useTenantSWR<PayRunVerification>(asked ? `${payRunPath(run.id)}/verification` : null, { revalidateOnFocus: false, revalidateOnReconnect: false });
    return (
        <div className="space-y-default">
            <section className={cn(cardVariants(), 'space-y-compact')} aria-labelledby="erp-payroll-checks-heading">
                <Heading level={2} id="erp-payroll-checks-heading">
                    {t('erp.payroll.checks.title')}
                </Heading>
                <p className="text-sm text-content-muted">{t(run.reconciled ? 'erp.payroll.checks.allPass' : 'erp.payroll.checks.somePass')}</p>
                <ul className="divide-y divide-border-subtle" id="erp-payroll-checks">
                    {run.checks.map((check) => (
                        <li key={check.code} className="flex items-start justify-between gap-default py-2 text-sm" data-check={check.code}>
                            <span className="min-w-0">
                                <span className="break-words text-content-default">{t(`erp.payroll.check.${check.code}`)}</span>
                                {!check.ok && check.differenceMinor !== null && check.differenceMinor !== 0 && (
                                    <span className="block text-xs text-content-muted">{t('erp.payroll.checks.offBy', { amount: difference(check.differenceMinor) })}</span>
                                )}
                                {!check.ok && check.employmentIds.length > 0 && (
                                    <span className="block break-words text-xs text-content-muted">{check.employmentIds.map((id) => personName(run, id)).join(', ')}</span>
                                )}
                            </span>
                            <StatusBadge variant={check.ok ? 'success' : 'error'} size="sm">
                                {t(check.ok ? 'erp.payroll.checks.ok' : 'erp.payroll.checks.failed')}
                            </StatusBadge>
                        </li>
                    ))}
                </ul>
            </section>
            <section className={cn(cardVariants(), 'space-y-compact')} aria-labelledby="erp-payroll-verify-heading">
                <div className="flex flex-wrap items-start justify-between gap-compact">
                    <div className="min-w-0 space-y-tight">
                        <Heading level={2} id="erp-payroll-verify-heading">
                            {t('erp.payroll.verify.title')}
                        </Heading>
                        <p className="text-sm text-content-muted">{t('erp.payroll.verify.hint')}</p>
                    </div>
                    <Button variant="secondary" size="sm" disabled={isValidating} onClick={() => (asked ? void mutate() : setAsked(true))} id="erp-payroll-verify">
                        {t('erp.payroll.verify.run')}
                    </Button>
                </div>
                {asked && isValidating && (
                    <p className="text-sm text-content-muted" role="status">
                        {t('erp.payroll.verify.running')}
                    </p>
                )}
                {error && !isValidating && <InlineNotice variant="error">{t('erp.hr.common.loadFailed')}</InlineNotice>}
                {again && !isValidating && !error && <VerificationResult run={run} result={again} />}
            </section>
        </div>
    );
}

function VerificationResult({ run, result }: { run: PayRunView; result: PayRunVerification }) {
    const { t, amount } = usePayrollWords();
    if (result.outcome === 'ENGINE_CHANGED')
        return (
            <InlineNotice variant="info" id="erp-payroll-verify-engine" title={t('erp.payroll.verify.engineChangedTitle')}>
                {t('erp.payroll.verify.engineChanged')}
            </InlineNotice>
        );
    if (result.outcome === 'REPRODUCED')
        return (
            <InlineNotice variant="success" id="erp-payroll-verify-same" title={t('erp.payroll.verify.sameTitle')}>
                {t('erp.payroll.verify.same', { people: result.payslips.length, lines: result.payslips.reduce((sum, p) => sum + p.linesCompared, 0) })}
            </InlineNotice>
        );
    const causes = [!result.rulesSame && 'rules', !result.totalsSame && 'totals'].filter((x): x is string => Boolean(x));
    return (
        <InlineNotice variant="error" id="erp-payroll-verify-differs" title={t('erp.payroll.verify.differsTitle')}>
            <ul className="space-y-tight">
                {causes.map((cause) => (
                    <li key={cause}>{t(`erp.payroll.verify.cause.${cause}`)}</li>
                ))}
                {result.payslips
                    .filter((p) => !p.same)
                    .map((p) => (
                        <li key={p.employmentId}>
                            {p.differences.length === 0
                                ? t('erp.payroll.verify.personDiffers', { name: personName(run, p.employmentId) })
                                : p.differences
                                      .map((d) => t('erp.payroll.verify.lineDiffers', { name: personName(run, p.employmentId), stored: d.storedMinor === null ? t('erp.payroll.change.nothing') : amount(d.storedMinor), again: d.againMinor === null ? t('erp.payroll.change.nothing') : amount(d.againMinor) }))
                                      .join(' ')}
                        </li>
                    ))}
            </ul>
        </InlineNotice>
    );
}
