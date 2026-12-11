/**
 * The Client's frame (Infleqt Audit 2a, #6231): beside the product's `(app)`
 * frame, never inside it, as the External auditor's is (owner decision
 * 2026-12-11), so the product's sidebar, bell and assistant are never a
 * Client's. It holds the workspace's name and a sign-out; the requests are
 * Phase 3.
 */
import { getTranslations } from 'next-intl/server';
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
    const { workspaceName } = await loadClient(tenantSlug);
    const t = await getTranslations('clientArea');

    return (
        <div className="min-h-screen bg-bg-page text-content-default">
            <header className="border-b border-border-subtle bg-bg-default">
                <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-default px-4 py-3">
                    <div className="min-w-0">
                        <div className="text-xs uppercase tracking-wide text-content-subtle">{t('title')}</div>
                        <div className="truncate font-medium" id="client-area-workspace">
                            {workspaceName}
                        </div>
                    </div>
                    <SignOutButton />
                </div>
            </header>
            <div className="mx-auto max-w-6xl px-4 py-6">{children}</div>
        </div>
    );
}
