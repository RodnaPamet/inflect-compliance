'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { cn } from '@inflect/ui/lib/cn';

const PAGES = ['batches', 'amounts', 'payees', 'limits'] as const;
const HREF: Record<(typeof PAGES)[number], string> = {
    batches: '/erp/payments',
    amounts: '/erp/payments/amounts',
    payees: '/erp/payments/payees',
    limits: '/erp/payments/limits',
};

/** The four lists of a book's payments, one book at a time (Inflect Business P21). */
export function PaymentsNav({ current, bookId }: { current: (typeof PAGES)[number]; bookId: string | null }) {
    const t = useTranslations('modules.erp.paymentsNav');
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
