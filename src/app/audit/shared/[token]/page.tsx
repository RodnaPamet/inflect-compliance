import { NextIntlClientProvider } from 'next-intl';
import { getLocale } from 'next-intl/server';

import { getShareLinkLocale } from '@/app-layer/usecases/audit-readiness';
import { workspaceMessages } from '@/lib/i18n/workspace-text';

import SharedPackClient from './SharedPackClient';
import { SHARED_PACK_MESSAGE_PATHS } from './shared-pack-messages';

/**
 * A shared audit pack link is shown in its workspace's default language
 * (#5996, owner decision 2026-11-28): its reader is outside the workspace, so
 * the product knows no language of theirs. When that differs from the
 * browser's, the page gets its own catalogue, in the workspace's language.
 */
export default async function SharedPackPage({ params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    const [locale, viewerLocale] = await Promise.all([getShareLinkLocale(token), getLocale()]);
    if (locale === viewerLocale) return <SharedPackClient />;
    const messages = await workspaceMessages(locale, SHARED_PACK_MESSAGE_PATHS);
    return (
        <NextIntlClientProvider locale={locale} messages={messages}>
            <SharedPackClient />
        </NextIntlClientProvider>
    );
}
