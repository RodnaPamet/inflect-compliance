'use client';

/**
 * What the year's filings rest on (Inflect Business P19): the rules each one
 * is worked out by, with an accountant's opinion on them, and who may approve.
 */
import { useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { ERP_PACKET_SERVICES } from '@/lib/erp/filing/contract';
import { FilingApproverCard } from './FilingApproverCard';
import { FilingRulesCard } from './FilingRulesCard';
import type { FilingViewProps } from './FilingsClient';

export function SetupView({ bookId, year, archived, filterDefs, strip, notice }: FilingViewProps) {
    const t = useTranslations('modules');
    return (
        <EntityListPage
            header={{ title: t('erp.filings.title'), description: t('erp.filings.description') }}
            kpis={strip}
            banner={notice}
            filters={{ defs: filterDefs }}
            body={
                !bookId ? (
                    <InlineEmptyState title={t('erp.filings.noBooks')} description={t('erp.filings.noBooksDesc')} />
                ) : (
                    <div className="space-y-section md:min-h-0 md:flex-1 md:overflow-y-auto" id="erp-filings-setup">
                        {ERP_PACKET_SERVICES.map((service) => (
                            <FilingRulesCard key={`${service}|${year}`} bookId={bookId} service={service} year={year} archived={archived} />
                        ))}
                        <FilingApproverCard bookId={bookId} archived={archived} />
                    </div>
                )
            }
        />
    );
}
