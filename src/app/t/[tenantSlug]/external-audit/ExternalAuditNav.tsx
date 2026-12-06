'use client';

/**
 * The External auditor's navigation (#6043): the home and each area the grant
 * lets them open, and nothing else. A scrolling strip, so it reads on a phone.
 */
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ScrollCueStrip } from '@/components/ui/scroll-cue-strip';
import { cn } from '@inflect/ui/lib/cn';
import type { ExternalAuditAreaName } from '@/lib/external-audit/areas';
import { EXTERNAL_AUDIT_AREA_SLUG } from '@/lib/external-audit/area-slugs';

export function ExternalAuditNav({ tenantSlug, areas }: { tenantSlug: string; areas: ExternalAuditAreaName[] }) {
    const t = useTranslations('externalAudit');
    const pathname = usePathname() ?? '';
    const home = `/t/${tenantSlug}/external-audit`;
    const items = [
        { key: 'home', href: home, label: t('home') },
        ...areas.map((a) => ({ key: a, href: `${home}/${EXTERNAL_AUDIT_AREA_SLUG[a]}`, label: t(`areas.${a}`) })),
    ];
    const active =
        items
            .filter((i) => pathname === i.href || (i.key !== 'home' && pathname.startsWith(`${i.href}/`)))
            .map((i) => i.key)[0] ?? 'home';

    return (
        <nav aria-label={t('navLabel')} data-testid="external-audit-nav">
            <ScrollCueStrip activeKey={active} activeSelector='[aria-current="page"]' listClassName="gap-tight px-1 py-1">
                {items.map((i) => (
                    <Link
                        key={i.key}
                        href={i.href}
                        aria-current={i.key === active ? 'page' : undefined}
                        className={cn(
                            'whitespace-nowrap rounded-md px-3 py-1.5 text-sm transition max-md:min-h-11 max-md:inline-flex max-md:items-center',
                            i.key === active
                                ? 'bg-bg-muted text-content-emphasis'
                                : 'text-content-muted hover:bg-bg-muted hover:text-content-default',
                        )}
                    >
                        {i.label}
                    </Link>
                ))}
            </ScrollCueStrip>
        </nav>
    );
}
