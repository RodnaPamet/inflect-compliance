'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { cn } from '@inflect/ui/lib/cn';

const PAGES = ['overview', 'transactions', 'matches'] as const;
const HREF: Record<(typeof PAGES)[number], string> = { overview: '/erp/bank', transactions: '/erp/bank/transactions', matches: '/erp/bank/matches' };

/** The bank's three lists, one book at a time (Inflect Business P20.3). */
export function BankNav({ current, bookId }: { current: (typeof PAGES)[number]; bookId: string | null }) {
    const t = useTranslations('modules.erp.bankNav');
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
