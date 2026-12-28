'use client';

/** The links between the purchasing pages (Inflect Business P25.3d1): one strip under each page's title. */
import Link from 'next/link';
import { cn } from '@inflect/ui/lib/cn';
import { ScrollCueStrip } from '@/components/ui/scroll-cue-strip';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { usePurchasingT } from './use-purchasing-ui';

export type PurchasingPage = 'orders' | 'reorder' | 'rules' | 'matches' | 'terms';

const PAGES: ReadonlyArray<{ key: PurchasingPage; href: string }> = [
    { key: 'orders', href: '/erp/purchasing' },
    { key: 'reorder', href: '/erp/purchasing/reorder' },
    { key: 'rules', href: '/erp/purchasing/reorder/rules' },
    { key: 'matches', href: '/erp/purchasing/bill-matches' },
    { key: 'terms', href: '/erp/purchasing/supplier-terms' },
];

export function PurchasingNav({ active }: { active: PurchasingPage }) {
    const t = usePurchasingT();
    const tenantHref = useTenantHref();
    return (
        <nav aria-label={t('nav.label')} data-testid="erp-purchasing-nav">
            <ScrollCueStrip activeKey={active} activeSelector='[aria-current="page"]' listClassName="gap-tight px-1 py-1">
                {PAGES.map((p) => (
                    <Link
                        key={p.key}
                        href={tenantHref(p.href)}
                        aria-current={p.key === active ? 'page' : undefined}
                        className={cn(
                            'whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition max-md:inline-flex max-md:min-h-11 max-md:items-center',
                            p.key === active
                                ? 'bg-bg-muted text-content-emphasis'
                                : 'text-content-muted hover:bg-bg-muted hover:text-content-default',
                        )}
                    >
                        {t(`nav.${p.key}`)}
                    </Link>
                ))}
            </ScrollCueStrip>
        </nav>
    );
}
