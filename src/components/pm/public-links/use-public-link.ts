'use client';

/**
 * The public link of a project's roadmap or of a page, as its own page holds it (Islestone
 * module 8.4e). The server says what there is when the page opens; after that the answers
 * of the person's own changes say it. The address is in the answer to making a link and in
 * no other, so it goes to the dialog and is not kept here.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import type { MadePublicLink, PublicLinkData, PublicLinkState } from '@/lib/pm/public-links/types';
import { formatDate } from '@inflect/ui/lib/format-date';

import { refusalText, useSettingsApi } from '../settings/settings-data';

/** What the link shows: a project's roadmap, or one page. */
export type PublicLinkOf = { readonly projectId: string } | { readonly pageId: string };

const pathOf = (of: PublicLinkOf): string => ('pageId' in of ? `/pm/pages/${encodeURIComponent(of.pageId)}/public-link` : `/pm/projects/${encodeURIComponent(of.projectId)}/public-link`);

export function usePublicLink(of: PublicLinkOf, state: PublicLinkState | null) {
    const tShare = useTranslations('modules.pm.publicLinks.share');
    const { send } = useSettingsApi();
    const [changed, setChanged] = useState<{ readonly link: PublicLinkData | null } | null>(null);
    const link = changed ? changed.link : (state?.link ?? null);
    const mayShare = state?.mayShare === true;

    return {
        link,
        mayShare,
        days: state?.days ?? null,
        /** Whether the page says anything of a public link: there is one, or the reader may make one. */
        shown: link !== null || mayShare,
        /** What it is until when, or that one could be made: for a place that says it in one control. */
        label: link ? tShare('openUntil', { date: formatDate(link.lastDay) }) : tShare('open'),
        /** The control's own words, where the day stands elsewhere on the page. */
        action: link ? tShare('manage') : tShare('open'),
        /** Make the link, in the place of the one there is: its address, or the sentence that says why not. */
        make: async (lastDay: string): Promise<{ address: string } | { refusal: string }> => {
            try {
                const made = await send<MadePublicLink>('POST', pathOf(of), { lastDay });
                setChanged({ link: made.link });
                return { address: made.address };
            } catch (err) {
                return { refusal: refusalText(err, tShare('failed')) };
            }
        },
        /** End it: null, or the sentence that says why not. */
        end: async (): Promise<string | null> => {
            try {
                await send('DELETE', pathOf(of));
                setChanged({ link: null });
                return null;
            } catch (err) {
                return refusalText(err, tShare('failed'));
            }
        },
    };
}

export type PublicLinkControl = ReturnType<typeof usePublicLink>;
