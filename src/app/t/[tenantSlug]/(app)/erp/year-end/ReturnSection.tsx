'use client';

/** Where the year's corporate tax return stands (Inflect Business P35.2), and the way to it. It stays blocked until the statistics' number is recorded. */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { buttonVariants } from '@/components/ui/button-variants';
import { InlineNotice } from '@/components/ui/inline-notice';
import { packetHref, packetState } from '@/lib/erp/filing/filing-ui';
import { Fact } from '../financial-statements/fields';
import { StepSection } from './StepSection';
import type { YearEndPageProps } from './YearEndClient';

export function ReturnSection({ data, standings, tenantSlug, bookId, year }: YearEndPageProps) {
    const t = useTranslations('modules.erp.yearEnd');
    const tPacket = useTranslations('modules.erp.filings.packetState');
    const made = data.taxReturn;
    const report = data.activityReport.items.find((i) => i.reportStatus === 'FILED') ?? null;
    return (
        <StepSection
            step="TAX_RETURN"
            standings={standings}
            action={
                <Link href={`/t/${tenantSlug}/erp/filings/corporate-tax?book=${encodeURIComponent(bookId)}&year=${year}`} prefetch={false} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="erp-year-end-tax-open">
                    {t('tax.open')}
                </Link>
            }
        >
            {!data.noActivity && (report === null || report.toCorrect) && (
                <InlineNotice variant="warning" id="erp-year-end-tax-blocked">
                    {t(report ? 'tax.blockedCorrection' : 'tax.blocked')}
                </InlineNotice>
            )}
            <dl className="grid grid-cols-2 gap-default md:grid-cols-4">
                <Fact label={t('tax.packet')} value={made ? tPacket(packetState(made)) : t('tax.noPacket')} />
                {report?.incomingNumber && <Fact label={t('activity.number')} value={report.incomingNumber} />}
            </dl>
            {made && (
                <Link href={packetHref(tenantSlug, made.id)} prefetch={false} className="inline-block text-sm text-content-info hover:underline" id="erp-year-end-packet-open">
                    {t('tax.openPacket', { revision: made.revision })}
                </Link>
            )}
        </StepSection>
    );
}
