/**
 * A project's roadmap, or one page, as anyone with its address reads it (Islestone module
 * 8.4e; plan 4.3 of phase 8). `/pm-share/` is a public path in `src/lib/auth/guard.ts`,
 * metered at the edge.
 *
 * It never reads the session: a member who opens the link is anyone else. What it draws is
 * `openPublicLink`'s answer and nothing more, on the server, with no script of its own and
 * nothing to ask the workspace afterwards but the pictures in the text. Every address that
 * shows nothing now is the one 404. It is shown in the workspace's language, as every page
 * this product serves to somebody outside (#5996).
 *
 * No search engine lists it, no referrer leaves it, and no cache keeps it: said here, and
 * on every answer at the edge.
 */
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';

import { openPublicLink } from '@/app-layer/usecases/pm/public-link-read';
import { PublicPage } from '@/components/pm/public/PublicPage';
import { PublicRoadmap } from '@/components/pm/public/PublicRoadmap';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';

export const dynamic = 'force-dynamic';

/** One reading of the link for each request, shared by the title and the page. */
const opened = cache((token: string) => openPublicLink(token));

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
    const link = await opened((await params).token);
    const title = link && (link.view.shows === 'roadmap' ? link.view.name : link.view.title);
    return { ...(title ? { title } : {}), robots: { index: false, follow: false }, referrer: 'no-referrer' };
}

export default async function PublicLinkPage({ params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    const link = await opened(token);
    if (!link) notFound();
    const { view, locale } = link;
    const t = await workspaceTranslator(locale, 'modules.pm.publicLinks.view');
    return <div lang={locale}>{view.shows === 'roadmap' ? <PublicRoadmap view={view} locale={locale} t={t} /> : <PublicPage view={view} token={token} t={t} />}</div>;
}
