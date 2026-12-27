'use client';

/**
 * The pieces every list on the Status page is made of (Islestone module 7.4a),
 * and a status report's too (7.4b): a link to an item, a line of a list, a list
 * with what it leaves out, and a list's section.
 */
import { useTranslations } from 'next-intl';
import { useId, type ReactNode } from 'react';

import { Heading } from '@inflect/ui/components/ui/typography';
import { TextLink } from '@/components/ui/text-link';
import type { StatusItem, StatusList } from '@/lib/pm/status/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

export function ItemLink({ item }: { item: StatusItem }) {
    const tenantHref = useTenantHref();
    return (
        <TextLink href={tenantHref(`/pm/work-items/${encodeURIComponent(item.key)}`)} className="max-w-full text-sm wrap-anywhere">
            {/* The link is a flex row: without this a long title breaks the key at its hyphen. */}
            <span className="shrink-0 self-start whitespace-nowrap tabular-nums">{item.key}</span> {item.title}
        </TextLink>
    );
}

/** One item and what is said of it: beside it, or below it on a phone. */
export function ItemLine({ item, note, children }: { item: StatusItem; note?: ReactNode; children?: ReactNode }) {
    return (
        <li className="space-y-tight border-t border-border-subtle py-3 first:border-t-0">
            <div className="flex flex-col gap-x-default gap-y-1 sm:flex-row sm:items-baseline sm:justify-between">
                <div className="min-w-0">
                    <ItemLink item={item} />
                </div>
                {note && <p className="text-xs text-content-muted sm:max-w-1/2 sm:shrink-0 sm:text-right">{note}</p>}
            </div>
            {children}
        </li>
    );
}

/** The items a list names, and how many it does not. */
export function Lines<T>({ list, label, children }: { list: StatusList<T>; /** Names the list for a screen reader when no heading does. */ label?: string; children: (item: T) => ReactNode }) {
    const t = useTranslations('modules.pm.projectStatus');
    return (
        <>
            {list.items.length > 0 && <ul aria-label={label}>{list.items.map(children)}</ul>}
            {list.more > 0 && <p className="text-xs text-content-muted">{t('more', { count: list.more })}</p>}
        </>
    );
}

export function StatusSection({ title, level = 3, count, about, testId, children }: { title: string; level?: 2 | 3; /** Null when it is not known. */ count: number | null; about?: ReactNode; testId: string; children: ReactNode }) {
    const id = useId();
    return (
        <section aria-labelledby={id} className="space-y-tight rounded-lg border border-border-subtle p-4" data-testid={testId}>
            <Heading level={level} id={id}>
                {title}
                {count !== null && <span className="tabular-nums text-content-muted"> ({count})</span>}
            </Heading>
            {about && <p className="text-xs text-content-muted">{about}</p>}
            {children}
        </section>
    );
}

/** What a list says when it is empty. */
export const Quiet = ({ children }: { children: ReactNode }) => <p className="text-sm text-content-muted">{children}</p>;
