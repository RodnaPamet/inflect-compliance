'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { cn } from '@inflect/ui/lib/cn';

const PAGES = ['forecast', 'boxes', 'vouchers', 'counts'] as const;
const HREF: Record<(typeof PAGES)[number], string> = {
    forecast: '/erp/cash',
    boxes: '/erp/cash/boxes',
    vouchers: '/erp/cash/vouchers',
    counts: '/erp/cash/counts',
};

/** A book's cash: the forecast, then its boxes, vouchers and counts (Inflect Business P21). */
export function CashNav({ current, bookId }: { current: (typeof PAGES)[number]; bookId: string | null }) {
    const t = useTranslations('modules.erp.cashNav');
    const href = useTenantHref();
    return (
        <nav aria-label={t('label')} className="flex flex-wrap gap-tight">
            {PAGES.map((page) => (
                <Link
                    key={page}
                    href={href(`${HREF[page]}${bookId ? `?book=${bookId}` : ''}`)}
                    aria-current={page === current ? 'page' : undefined}
                    className={cn('rounded-md px-3 py-1.5 text-sm', page === current ? 'bg-bg-muted text-content-emphasis' : 'text-content-muted hover:text-content-default')}
                >
                    {t(page)}
                </Link>
            ))}
        </nav>
    );
}
