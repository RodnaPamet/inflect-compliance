'use client';

/**
 * WHETHER A MARGIN ADDS UP (Infleqt Audit 8H): its lines, revenue as filed and the lines' own cost
 * held to what the import summed of the sales file, and its periods and groups to its whole. The
 * server compares; this only says what it found.
 */
import { Heading } from '@/components/ui/typography';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import type { MarginRunView } from '@/app-layer/usecases/audit-inventory-margin';
import type { MarginCheckResult, MarginSide } from '@/lib/audit-inventory/margin-reconcile';

import { useMarginWords } from '../_components/margin-ui';

const VARIANT = { MATCH: 'success', DIFFERS: 'error', NOT_CHECKED: 'neutral' } as const;
const NOTICE = { MATCH: 'success', DIFFERS: 'error', NOT_CHECKED: 'info' } as const;

export function MarginReconciliation({ run }: { run: MarginRunView }) {
    const words = useMarginWords();
    const { t, cents } = words;
    const { state, checks } = run.reconciled;
    const side = ({ lines, amount }: MarginSide) => [t('reconcile.lines', { count: lines }), ...(amount === null ? [] : [cents(amount, run.list.currency)])].join(' · ');
    const said = (one: MarginCheckResult) =>
        one.state === 'NOT_CHECKED' ? (
            <p className="text-content-muted">{t(`reconcile.notChecked.${one.why}`)}</p>
        ) : (
            <p className="tabular-nums text-content-muted">
                {t('reconcile.run')}: {side(one.run)} · {t('reconcile.against')}: {side(one.against)}
            </p>
        );
    return (
        <section className="space-y-default" aria-labelledby="margin-reconcile-heading" id="margin-reconcile">
            <Heading level={2} id="margin-reconcile-heading">
                {t('reconcile.title')}
            </Heading>
            <InlineNotice variant={NOTICE[state]} id="margin-reconcile-state">
                {t(`reconcile.state.${state}`)}
            </InlineNotice>
            <ul className="space-y-compact text-sm">
                {checks.map((one) => (
                    <li key={one.check} id={`margin-reconcile-${one.check}`} className="flex flex-col gap-1 md:flex-row md:items-start md:justify-between md:gap-default">
                        <div className="min-w-0 wrap-anywhere">
                            <p className="text-content-default">{t(`reconcile.check.${one.check}`)}</p>
                            {said(one)}
                        </div>
                        <StatusBadge size="sm" variant={VARIANT[one.state]}>
                            {t(`reconcile.badge.${one.state}`)}
                        </StatusBadge>
                    </li>
                ))}
            </ul>
            <p className="text-xs text-content-muted">{t('reconcile.exactly')}</p>
        </section>
    );
}
