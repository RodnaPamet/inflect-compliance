'use client';

/**
 * A work item and the pages about it (Islestone module A26c; Islestone's
 * `page-panels.tsx`, sub-phase 4.1c, same licensor; its owner decision 353):
 * "Link a page", and "Mentioned in pages and canvases", the pages whose text
 * names this item and the canvases that show it (A30a), those the reader may
 * read. Loaded with the item's Links tab.
 */
import { useTranslations } from 'next-intl';

import { TextLink } from '@/components/ui/text-link';
import { PagePicker } from '@/components/pm/pages/PagePicker';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { MentioningPages } from '@/lib/pm/work-items/refs';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';

import { itemPaths, useWorkItemCollab } from '../data/use-work-item-collab';

const useMentioningPages = (workItemId: string) => useTenantSWR<MentioningPages>(itemPaths(workItemId).pages);

export function LinkPagePicker({ workItemId }: { workItemId: string }) {
    const tPageLink = useTranslations('modules.pm.workItems');
    const collab = useWorkItemCollab(workItemId);
    const { data } = useMentioningPages(workItemId);
    // Offered to somebody who reads pages; the server asks again.
    if (!data?.readsPages) return null;
    return <PagePicker id={`links-page-${workItemId}`} value={null} onChange={(page) => page && void collab.addPageLink(page.id)} label={tPageLink('detail.linkPage')} placeholder={tPageLink('detail.linkPage')} />;
}

const KINDS = [
    { kind: 'TEXT', group: 'detail.mentionedInTextPages' },
    { kind: 'CANVAS', group: 'detail.mentionedInCanvases' },
] as const;

export function MentionedInPages({ workItemId }: { workItemId: string }) {
    const tMentioned = useTranslations('modules.pm.workItems');
    const tenantHref = useTenantHref();
    const { data } = useMentioningPages(workItemId);
    if (!data || data.pages.length === 0) return null;
    return (
        <section aria-labelledby={`mentioned-in-pages-${workItemId}`} className="space-y-default">
            <Heading level={3} as="h2" id={`mentioned-in-pages-${workItemId}`}>
                {tMentioned('detail.mentionedInPages')}
            </Heading>
            {KINDS.map(({ kind, group }) => ({ group, pages: data.pages.filter((p) => p.kind === kind) }))
                .filter(({ pages }) => pages.length > 0)
                .map(({ group, pages }) => (
                    <div key={group} className="space-y-tight">
                        <p className="text-sm text-content-muted">{tMentioned(group)}</p>
                        <ul className="space-y-tight" aria-label={tMentioned(group)}>
                            {pages.map((p) => (
                                <li key={p.id} className="text-sm">
                                    <TextLink href={tenantHref(`/pm/pages/${encodeURIComponent(p.id)}`)} className="max-w-full wrap-anywhere">
                                        {p.title}
                                    </TextLink>
                                </li>
                            ))}
                        </ul>
                    </div>
                ))}
        </section>
    );
}
