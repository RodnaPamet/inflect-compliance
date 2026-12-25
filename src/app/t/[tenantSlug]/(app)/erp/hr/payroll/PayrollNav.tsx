'use client';

import Link from 'next/link';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { cn } from '@inflect/ui/lib/cn';
import { DECLARATION_MONTH_PATH, DECLARATIONS_PATH } from '@/lib/erp/declarations/declarations-ui';
import { useHrT } from '../use-hr-ui';
import { PAYROLL_PATH } from './payroll-ui';

const PAGES = ['payroll', 'declarations', 'month'] as const;
const HREF: Readonly<Record<(typeof PAGES)[number], string>> = { payroll: PAYROLL_PATH, declarations: DECLARATIONS_PATH, month: DECLARATION_MONTH_PATH };

/** Payroll, what is declared from it, and the month compared, one employer at a time (Inflect Business P24). */
export function PayrollNav({ current, bookId }: { current: (typeof PAGES)[number]; bookId: string | null }) {
    const t = useHrT();
    const href = useTenantHref();
    return (
        <nav aria-label={t('erp.declarations.nav.label')} className="flex flex-wrap gap-tight" id="erp-payroll-nav">
            {PAGES.map((page) => (
                <Link
                    key={page}
                    href={href(`${HREF[page]}${bookId ? `?book=${bookId}` : ''}`)}
                    aria-current={page === current ? 'page' : undefined}
                    className={cn('rounded-md px-3 py-1.5 text-sm', page === current ? 'bg-bg-muted text-content-emphasis' : 'text-content-muted hover:text-content-default')}
                >
                    {t(`erp.declarations.nav.${page}`)}
                </Link>
            ))}
        </nav>
    );
}
