'use client';

/**
 * The three pages of the filings section (Inflect Business P19): what is owed
 * and where it stands, the corporate tax return, and the SAF-T file.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ScrollCueStrip } from '@/components/ui/scroll-cue-strip';
import { cn } from '@inflect/ui/lib/cn';

export type FilingsSection = 'register' | 'corporate-tax' | 'saft';

export function FilingsNav({ tenantSlug, active }: { tenantSlug: string; active: FilingsSection }) {
    const t = useTranslations('modules');
    const links: ReadonlyArray<{ section: FilingsSection; href: string }> = [
        { section: 'register', href: `/t/${tenantSlug}/erp/filings` },
        { section: 'corporate-tax', href: `/t/${tenantSlug}/erp/filings/corporate-tax` },
        { section: 'saft', href: `/t/${tenantSlug}/erp/filings/saft` },
    ];
    return (
        <nav aria-label={t('erp.filings.nav.label')} data-testid="erp-filings-nav">
            <ScrollCueStrip activeKey={active} activeSelector='[aria-current="page"]' listClassName="gap-tight">
                {links.map(({ section, href }) => (
                    <Link
                        key={section}
                        href={href}
                        prefetch={false}
                        aria-current={section === active ? 'page' : undefined}
                        className={cn(
                            'whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition max-md:inline-flex max-md:min-h-11 max-md:items-center',
                            section === active ? 'bg-bg-muted text-content-emphasis' : 'text-content-muted hover:bg-bg-muted hover:text-content-default',
                        )}
                    >
                        {t(`erp.filings.nav.${section}`)}
                    </Link>
                ))}
            </ScrollCueStrip>
        </nav>
    );
}
