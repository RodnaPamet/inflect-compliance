'use client';

/**
 * The page's one action: whatever the year needs next (Inflect Business P19).
 * The months, the closing entry and the lock belong to the month close, so
 * those steps lead there; nothing here books or closes anything.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { citComputed, type CitStep, type CitView } from '@/lib/erp/cit/cit-ui';
import { closeRunHref } from '@/lib/erp/close/close-ui';
import type { CitPageProps } from './CorporateTaxClient';

/** What the button does for each step; the server names the close run for a month it froze. */
function actOf(step: CitStep, view: CitView): 'close' | 'run' | 'facts' | 'findings' | 'packets' | null {
    if (step === 'MONTHS') return 'close';
    if (step === 'FACTS') return 'facts';
    if (step === 'BLOCKERS') return view === 'computation' ? null : 'findings';
    if (step === 'BOOK' || step === 'LOCK') return 'run';
    if (step === 'PREPARE') return view === 'packets' ? null : 'packets';
    return null;
}

export function StepAction({ tenantSlug, bookId, data, canManage, step, view, open, go }: CitPageProps & { step: CitStep; view: CitView }) {
    const t = useTranslations('modules.erp.corporateTax');
    const act = canManage ? actOf(step, view) : null;
    if (!act) return null;
    const label = t(`stepAction.${step as Exclude<CitStep, 'NO_RULES'>}`);
    if (act === 'close' || act === 'run') {
        const runId = act === 'run' ? citComputed(data)?.close.frozen?.closeRunId : null;
        return (
            <Link
                href={runId ? closeRunHref(tenantSlug, bookId, runId) : `/t/${tenantSlug}/erp/close?book=${encodeURIComponent(bookId)}`}
                prefetch={false}
                className={buttonVariants({ variant: 'primary' })}
                id="erp-cit-step"
            >
                {label}
            </Link>
        );
    }
    const onClick = act === 'facts' ? () => open({ kind: 'facts', part: 'year' }) : () => go(act === 'packets' ? 'packets' : 'computation');
    return (
        <Button variant="primary" onClick={onClick} id="erp-cit-step">
            {label}
        </Button>
    );
}
