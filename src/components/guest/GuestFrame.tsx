'use client';

/**
 * The frame of a guest of a project (module map, 8.4g): beside the product's own, as a
 * Client's is, and never inside it. It names the workspace they are a guest of and holds
 * what a guest has: their projects, the work items of them, their Inbox with how many are
 * unread, the language, their own account, and the way out. No product menu, no search of
 * the workspace, no assistant.
 *
 * Client side, unlike the Client's frame: the page being read is marked, the unread count
 * is read again on focus, and everything inside is told that it is a guest's (`GuestView`).
 */
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

import { useSignOut } from '@/lib/hooks/use-sign-out';
import { LocaleSwitcher } from '@/components/layout/LocaleSwitcher';
import { MAIN_CONTENT } from '@/components/layout/main-content';
import { SkipToContent } from '@/components/layout/SkipToContent';
import { useRailCount } from '@/components/modules/use-rail-count';
import { NavigationTracker } from '@/components/nav/NavigationTracker';
import { Button } from '@/components/ui/button';
import { TextLink } from '@/components/ui/text-link';
import { PM_GUEST_MENU } from '@/lib/modules/pm/contract/guest-routes';
import { useTenantContext, useTenantHref } from '@/lib/tenant-context-provider';
import { cn } from '@inflect/ui/lib/cn';

import { GuestView } from './guest-view';

function Unread({ url }: { url: string }) {
    const tUnread = useTranslations('guestArea');
    const count = useRailCount(url);
    if (count === undefined) return null;
    return (
        <span className="ml-1 rounded-full bg-bg-muted px-1.5 text-xs tabular-nums text-content-emphasis" data-testid="guest-unread">
            {count}
            <span className="sr-only"> {tUnread('unread')}</span>
        </span>
    );
}

export function GuestFrame({
    otherWorkspaces,
    menu = true,
    children,
}: {
    /** They have other workspaces or an organization to go to. */
    otherWorkspaces: boolean;
    /** Off while a page asks for their code: the rest would send them back to it. */
    menu?: boolean;
    children: ReactNode;
}) {
    const t = useTranslations('guestArea');
    const tCommon = useTranslations('common');
    const signOut = useSignOut();
    const pathname = usePathname() ?? '';
    const { tenantName, tenantSlug } = useTenantContext();
    const tenantHref = useTenantHref();
    const at = (page: string) => tenantHref(`/pm/${page}`);
    return (
        <GuestView>
            <div className="flex min-h-screen flex-col bg-bg-page text-content-default">
                <SkipToContent label={tCommon('skipToContent')} />
                <header className="no-print border-b border-border-subtle bg-bg-default">
                    <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-section gap-y-tight px-4 py-3">
                        <div className="min-w-0">
                            <div className="text-lg font-semibold wrap-anywhere" id="guest-area-workspace">
                                {tenantName}
                            </div>
                            <div className="text-sm text-content-muted">{t('asGuest')}</div>
                        </div>
                        <div className="flex flex-wrap items-center gap-default">
                            <LocaleSwitcher />
                            {otherWorkspaces && (
                                <TextLink href="/tenants" tone="muted" className="text-sm" id="guest-area-workspaces">
                                    {t('workspaces')}
                                </TextLink>
                            )}
                            <TextLink href="/account/profile" tone="muted" className="text-sm" id="guest-area-account">
                                {t('account')}
                            </TextLink>
                            <Button type="button" variant="secondary" text={t('signOut')} onClick={() => void signOut()} />
                        </div>
                        {menu && (
                            <nav className="flex w-full flex-wrap gap-default" aria-label={t('navLabel')}>
                                {PM_GUEST_MENU.map(({ page, unread, holds = [] }) => {
                                    const current = [page, ...holds].some((folder) => pathname === at(folder) || pathname.startsWith(`${at(folder)}/`));
                                    return (
                                        <Link
                                            key={page}
                                            href={at(page)}
                                            aria-current={current ? 'page' : undefined}
                                            className={cn(
                                                'inline-flex items-center border-b-2 py-1 text-sm pointer-coarse:min-h-11',
                                                current ? 'border-[var(--brand-default)] font-medium text-content-emphasis' : 'border-transparent text-content-muted hover:text-content-emphasis',
                                            )}
                                        >
                                            {t(`menu.${page}`)}
                                            {unread && <Unread url={`/api/t/${tenantSlug}/pm/${unread}`} />}
                                        </Link>
                                    );
                                })}
                            </nav>
                        )}
                    </div>
                </header>
                {/* The page's main content is a landmark, as in the product's frame. */}
                <main {...MAIN_CONTENT} className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-6 outline-none">
                    <NavigationTracker />
                    {children}
                </main>
            </div>
        </GuestView>
    );
}
