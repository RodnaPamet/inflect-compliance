'use client';

/**
 * The tabs between the pages of one entry of the module's menu (Roadmap, Checklists,
 * Time, Automations): links, so each tab is its own page and address, the current one
 * marked. On a touch screen a tab is 44 px high (8.5).
 */
import Link from '@/components/pm/links';
import { usePathname } from 'next/navigation';

import { cn } from '@inflect/ui/lib/cn';

export function SectionTabs({ label, tabs, testId }: { label: string; tabs: ReadonlyArray<{ href: string; text: string }>; testId: string }) {
    const pathname = usePathname();
    return (
        <nav aria-label={label} className="flex gap-tight border-b border-border-subtle" data-testid={testId}>
            {tabs.map((tab) => {
                const current = pathname === tab.href;
                return (
                    <Link
                        key={tab.href}
                        href={tab.href}
                        aria-current={current ? 'page' : undefined}
                        className={cn(
                            'inline-flex items-center border-b-2 px-3 py-2 text-sm pointer-coarse:min-h-11',
                            current ? 'border-[var(--brand-default)] font-medium text-content-emphasis' : 'border-transparent text-content-muted hover:text-content-emphasis',
                        )}
                    >
                        {tab.text}
                    </Link>
                );
            })}
        </nav>
    );
}
