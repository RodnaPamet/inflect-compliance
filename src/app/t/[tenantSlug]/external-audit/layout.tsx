/**
 * The External auditor's frame (#6043, auditor step 14b): beside the
 * product's `(app)` frame, never inside it (owner decision 2026-12-02), so
 * the product's sidebar, bell and assistant are never theirs.
 *
 * It holds the workspace's name, a sign-out, the banner saying who shared
 * access and until when, and a navigation of only the areas the grant opens.
 * The granter's display name is the one person the namespace names.
 */
import { getTranslations } from 'next-intl/server';
import { MAIN_CONTENT } from '@/components/layout/main-content';
import { SkipToContent } from '@/components/layout/SkipToContent';
import { getDateFormatters } from '@/lib/i18n/date-format-server';
import { loadExternalAudit } from './load';
import { ExternalAuditNav } from './ExternalAuditNav';
import { SignOutButton } from './SignOutButton';

export const dynamic = 'force-dynamic';

export default async function ExternalAuditLayout({
    children,
    params,
}: {
    children: React.ReactNode;
    params: Promise<{ tenantSlug: string }>;
}) {
    const { tenantSlug } = await params;
    const { overview } = await loadExternalAudit(tenantSlug);
    const t = await getTranslations('externalAudit');
    const tCommon = await getTranslations('common');
    // A server component renders outside the reader's locale provider.
    const { formatDate } = await getDateFormatters();

    return (
        <div className="min-h-screen bg-bg-page text-content-default">
            <SkipToContent label={tCommon('skipToContent')} />
            <header className="border-b border-border-subtle bg-bg-default">
                <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-default px-4 py-3">
                    <div className="min-w-0">
                        <div className="text-xs uppercase tracking-wide text-content-subtle">{t('title')}</div>
                        <div className="truncate font-medium" data-testid="external-audit-workspace">
                            {overview.workspaceName}
                        </div>
                    </div>
                    <div className="w-auto">
                        <SignOutButton />
                    </div>
                </div>
                {overview.granted && (
                    <div className="mx-auto max-w-6xl px-4 pb-3 space-y-tight">
                        <p className="text-sm text-content-muted" data-testid="external-audit-banner">
                            {overview.grantedBy
                                ? t('sharedBy', { name: overview.grantedBy, date: formatDate(overview.expiresAt) })
                                : t('sharedUntil', { date: formatDate(overview.expiresAt) })}
                            {' · '}
                            {overview.cycles
                                ? t('scopeCycles', { list: overview.cycles.join(', ') || '—' })
                                : t('scopeWorkspace')}
                        </p>
                        <ExternalAuditNav tenantSlug={tenantSlug} areas={overview.areas.map((a) => a.area)} />
                    </div>
                )}
            </header>
            {/* A landmark, as in the product's frame: assistive technology jumps to it. */}
            <main {...MAIN_CONTENT} className="mx-auto max-w-6xl px-4 py-6 outline-none">
                {children}
            </main>
        </div>
    );
}
