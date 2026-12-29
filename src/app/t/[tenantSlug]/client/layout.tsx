/**
 * The Client's frame (Infleqt Audit 2a, #6231; 3a, #6236): beside the
 * product's `(app)` frame, never inside it, as the External auditor's is
 * (owner decision 2026-12-11), so the product's sidebar, assistant and user
 * menu are never a Client's. Its bell is the client's own (3e, #6240): the
 * shared bell reading the client namespace's notifications.
 *
 * It names the two parties (owner decision 57): the client company, which is
 * this workspace, leads, and the audit firm, its organization, stands beside
 * it as the auditor. It carries the language switch (58), a link to the
 * person's own account pages (59), a link to the client's help guides
 * (5b), a sign-out, the namespace's one navigation link, Requests (60; 3b,
 * #6237), and the files being sent in pieces.
 */
import { getLocale, getTranslations } from 'next-intl/server';
import { LocaleSwitcher } from '@/components/layout/LocaleSwitcher';
import { MAIN_CONTENT } from '@/components/layout/main-content';
import { NotificationsBell } from '@/components/layout/notifications-bell';
import { SkipToContent } from '@/components/layout/SkipToContent';
import { UploadsHost } from '@/components/upload-panel/UploadsHost';
import { TextLink } from '@/components/ui/text-link';
import { auditClientHelpUrl } from '@/lib/edition/help-links';
import { loadClient } from './load';
import { SignOutButton } from './SignOutButton';

export const dynamic = 'force-dynamic';

export default async function ClientLayout({
    children,
    params,
}: {
    children: React.ReactNode;
    params: Promise<{ tenantSlug: string }>;
}) {
    const { tenantSlug } = await params;
    const { workspaceName, firmName } = await loadClient(tenantSlug);
    const t = await getTranslations('clientArea');
    const tCommon = await getTranslations('common');

    return (
        <div className="min-h-screen bg-bg-page text-content-default">
            <SkipToContent label={tCommon('skipToContent')} />
            <header className="border-b border-border-subtle bg-bg-default">
                <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-default px-4 py-3">
                    <div className="min-w-0">
                        <div className="text-lg font-semibold wrap-anywhere" id="client-area-workspace">
                            {workspaceName}
                        </div>
                        {firmName && (
                            <div className="text-sm text-content-muted wrap-anywhere" id="client-area-firm">
                                {t('auditedBy', { firm: firmName })}
                            </div>
                        )}
                    </div>
                    <nav className="flex flex-wrap items-center gap-default" aria-label={t('navLabel')}>
                        <TextLink href={`/t/${encodeURIComponent(tenantSlug)}/client`} id="client-area-requests" className="text-sm">
                            {t('requests')}
                        </TextLink>
                    </nav>
                    <div className="flex flex-wrap items-center gap-default">
                        <NotificationsBell client />
                        <LocaleSwitcher />
                        {/* The client's guides on the help site, in the
                            language of the page (5b). */}
                        <TextLink
                            href={auditClientHelpUrl(await getLocale())}
                            external
                            target="_blank"
                            rel="noopener noreferrer"
                            id="client-area-help"
                            tone="muted"
                            className="text-sm"
                        >
                            {t('help')}
                        </TextLink>
                        <TextLink href="/account/profile" id="client-area-account" tone="muted" className="text-sm">
                            {t('account')}
                        </TextLink>
                        <SignOutButton />
                    </div>
                </div>
            </header>
            {/* The page's main content is a landmark, as the product frame's is
                (`AppShellFrame`): assistive technology jumps to it (3H). */}
            <main {...MAIN_CONTENT} className="mx-auto max-w-6xl px-4 py-6 outline-none">
                {children}
            </main>
            {/* A large file goes on while the person looks at another request. */}
            <UploadsHost uploadsPaths={[`/api/t/${tenantSlug}/client/uploads`]} />
        </div>
    );
}
