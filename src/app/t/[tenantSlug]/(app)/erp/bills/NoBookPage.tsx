'use client';

/** Bills and protocols before any books exist: what is missing, and the one place that sets it up. */
import { BoxArchive } from '@inflect/ui/components/ui/icons/glyphs/box-archive';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { useErpT } from '../_shared/use-erp-ui';

export function NoBookPage({ of }: { of: 'bills' | 'protocols' }) {
    const t = useErpT();
    const href = useTenantHref();
    return (
        <EntityListPage
            header={{ back: { smart: true }, title: t(of === 'bills' ? 'erp.bills.title' : 'erp.bills.protocols.title') }}
            body={
                <EmptyState
                    icon={BoxArchive}
                    title={t('erp.bills.noBookTitle')}
                    description={t('erp.bills.noBookDescription')}
                    primaryAction={{ label: t('erp.bills.toSetup'), href: href('/erp/setup') }}
                />
            }
        />
    );
}
