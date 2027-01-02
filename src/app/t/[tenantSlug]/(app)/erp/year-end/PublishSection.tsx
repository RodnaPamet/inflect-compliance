'use client';

/** Where the published annual statements stand (Inflect Business P35.3). The package is prepared on the statements' own page. */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { buttonVariants } from '@/components/ui/button-variants';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import { PUBLICATION_VARIANT, STATEMENT_SET_VARIANT, statementSetHref, statementStatusKey } from '@/lib/erp/statements/statements-ui';
import { Fact } from '../financial-statements/fields';
import { StepSection } from './StepSection';
import type { YearEndPageProps } from './YearEndClient';

export function PublishSection({ data, standings, tenantSlug, bookId, year }: YearEndPageProps) {
    const t = useTranslations('modules.erp.yearEnd');
    const tWords = useTranslations('modules.erp.financialStatements');
    const { set, published, facts } = data.statements;
    const href = set ? statementSetHref(tenantSlug, bookId, set.id) : `/t/${tenantSlug}/erp/financial-statements?book=${encodeURIComponent(bookId)}&year=${year}`;
    return (
        <StepSection
            step="STATEMENTS"
            standings={standings}
            action={
                <Link href={href} prefetch={false} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="erp-year-end-statements-open">
                    {t('publish.open')}
                </Link>
            }
        >
            {data.noActivity && !set && <InlineNotice variant="info">{t('publish.inactiveHint')}</InlineNotice>}
            {set?.toCorrect && <InlineNotice variant="warning">{t('publish.toCorrect')}</InlineNotice>}
            <dl className="grid grid-cols-2 gap-default md:grid-cols-4">
                <Fact label={t('publish.set')} value={set ? tWords(`setStatus.${statementStatusKey(STATEMENT_SET_VARIANT, set.setStatus)}`) : t('publish.noSet')} />
                <Fact label={t('publish.package')} value={published ? tWords(`publicationStatus.${statementStatusKey(PUBLICATION_VARIANT, published.packageStatus)}`) : t('publish.noPackage')} />
                {published?.externalReference && <Fact label={tWords('filed.reference')} value={published.externalReference} />}
                <Fact label={tWords('publication.deadline')} value={facts?.deadline ? tWords('publication.deadlineToConfirm', { day: formatDate(facts.deadline) }) : tWords('publication.deadlineUnknown')} />
            </dl>
        </StepSection>
    );
}
