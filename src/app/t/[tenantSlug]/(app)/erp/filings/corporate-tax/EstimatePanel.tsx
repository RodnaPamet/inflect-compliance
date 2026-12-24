'use client';

/**
 * The tax on a frozen December, and the closing entry it still needs
 * (Inflect Business P19). The server names the entry; a person proposes it
 * on December's close and another approves it there. Nothing is booked here.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { SkeletonCard } from '@/components/ui/skeleton';
import { closeRunHref } from '@/lib/erp/close/close-ui';
import { useFilingPeriod } from '../use-filing-words';
import type { CitPageProps } from './CorporateTaxClient';
import { Fact, Section } from './fields';

export function EstimatePanel({ tenantSlug, bookId, money, estimate }: CitPageProps) {
    const t = useTranslations('modules.erp.corporateTax');
    const period = useFilingPeriod();
    const entry = estimate.data?.closingEntry ?? null;
    const back = entry !== null && entry.toBookMinor.startsWith('-');
    const nothing = entry?.toBookMinor === '0';
    return (
        <Section id="erp-cit-estimate" title={t('estimate.title')} description={t('estimate.desc')}>
            {!entry && estimate.failed ? (
                <InlineNotice variant="error">{t('estimate.failed')}</InlineNotice>
            ) : !entry ? (
                <SkeletonCard lines={2} />
            ) : (
                <>
                    <dl className="grid grid-cols-2 gap-default md:grid-cols-3">
                        <Fact label={t('estimate.due')} value={money(entry.dueMinor)} />
                        <Fact label={t('estimate.booked')} value={money(entry.bookedMinor)} />
                        <Fact label={back ? t('estimate.takeBack') : t('estimate.toBook')} value={money(back ? entry.toBookMinor.slice(1) : entry.toBookMinor)} />
                    </dl>
                    <p className="text-sm text-content-default" id="erp-cit-estimate-next">
                        {entry.proposed ? t('estimate.waiting') : nothing ? t('estimate.nothing') : back ? t('estimate.howBack', { month: period(entry.periodCode, true) }) : t('estimate.how', { month: period(entry.periodCode, true) })}
                    </p>
                    {entry.runId && (
                        <Link href={closeRunHref(tenantSlug, bookId, entry.runId)} prefetch={false} className="inline-block text-sm text-content-emphasis underline" id="erp-cit-estimate-run">
                            {t('estimate.openRun', { month: period(entry.periodCode, true) })}
                        </Link>
                    )}
                </>
            )}
        </Section>
    );
}
