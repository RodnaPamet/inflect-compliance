'use client';

/**
 * What the file says of the company itself (Inflect Business P19): the
 * details on record, or that there are none yet. The company number and the
 * VAT number come from the book and are changed there.
 */
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Skeleton } from '@/components/ui/skeleton';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { countryLabel, saftProfilePath, type SaftProfileWire } from '@/lib/erp/saft/saft-ui';
import { formatDate } from '@inflect/ui/lib/format-date';
import { addressLine } from './AddressFields';
import { CompanyModal } from './CompanyModal';
import { Fact, PageBody, Section } from './fields';
import type { SaftViewProps } from './SaftClient';
import { useSaftDialog } from './use-saft-dialog';

export function CompanyView({ bookId, filterDefs, strip, header, noBook }: SaftViewProps) {
    const t = useTranslations('modules.erp.saft');
    const locale = useLocale();
    const read = useTenantSWR<SaftProfileWire>(bookId ? saftProfilePath(bookId) : null);
    const { dialog, open, close, done, stale } = useSaftDialog<'edit'>(() => void read.mutate());
    const wire = read.data ?? null;
    const p = wire?.details?.profile ?? null;
    return (
        <EntityListPage
            header={{
                ...header,
                description: t('company.description'),
                actions: wire?.can.edit ? (
                    <Button variant="primary" onClick={() => open('edit')} id="erp-saft-company-edit">
                        {t(p ? 'company.edit' : 'company.enter')}
                    </Button>
                ) : undefined,
            }}
            kpis={strip}
            banner={read.error ? <InlineNotice variant="error">{t('loadFailed')}</InlineNotice> : undefined}
            filters={{ defs: filterDefs }}
            body={
                !bookId ? (
                    noBook
                ) : !wire ? (
                    read.error ? null : <Skeleton className="h-40 w-full" />
                ) : !p && wire.details ? (
                    <InlineNotice variant="warning">{t('readAgain.company')}</InlineNotice>
                ) : !p ? (
                    <InlineEmptyState title={t('company.noDetails')} description={t(wire.can.edit ? 'company.noDetailsDesc' : 'company.askKeeper')} />
                ) : (
                    <PageBody>
                        <Section id="erp-saft-company" title={t('company.title')} description={t('company.savedOn', { date: formatDate(wire.details?.savedAt ?? null) })}>
                            <dl className="grid grid-cols-1 gap-default sm:grid-cols-2 md:grid-cols-3">
                                <Fact label={t('field.companyName')} value={p.companyName} />
                                <Fact label={t('company.number')} value={wire.book.taxpayerId} />
                                <Fact label={t('company.vatNumber')} value={wire.book.vatNumber ?? t('company.noVat')} />
                                <Fact label={t('address.title')} value={addressLine(p.address, countryLabel(p.address.country, locale))} />
                                <Fact label={t('company.contact')} value={`${p.contact.firstName} ${p.contact.lastName}`} />
                                <Fact label={t('company.reach')} value={`${p.contact.telephone}, ${p.contact.email}`} />
                                <Fact label={t('field.ibans')} value={<span className="font-mono">{p.ibans.join(', ')}</span>} />
                                <Fact label={t('field.accountingBasis')} value={t(`basis.${p.accountingBasis}`)} />
                                <Fact label={t('group.title')} value={t(`group.position.p${p.groupPosition}`)} />
                                {p.parents.length > 0 && (
                                    <Fact
                                        label={t('group.parents')}
                                        value={p.parents.map((q) => (q.place === 'BG' ? `${q.name} (${q.companyNumber})` : `${q.nameCyrillic} / ${q.nameLatin} (${countryLabel(q.country, locale)})`)).join(', ')}
                                    />
                                )}
                            </dl>
                        </Section>
                    </PageBody>
                )
            }
        >
            {dialog && wire && <CompanyModal read={wire} onClose={close} onDone={done} onStale={stale} />}
        </EntityListPage>
    );
}
