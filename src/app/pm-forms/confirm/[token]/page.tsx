/**
 * A public form's requester confirms their address (Islestone module A9b2;
 * Islestone's `src/app/f/confirm/[token]/page.tsx`, sub-phase 2.6b, same
 * licensor; its owner decision 89): the page the confirmation email links
 * to. Opening it changes nothing (mail scanners follow links); its button
 * POSTs the token. It reads nothing, so it says nothing about whether the
 * token is valid until the button is pressed. Closed with public forms.
 *
 * Its language is the email's, which the link names (`?lang=`): asking the
 * token's workspace would tell a valid token from any other. No referrer
 * leaves the page (the token is in its address), and it is not indexed.
 */
import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { notFound } from 'next/navigation';

import { ConfirmAddress } from '@/components/pm/intake/public/ConfirmAddress';
import { PUBLIC_INTAKE_MESSAGE_PATHS } from '@/components/pm/intake/public/messages';
import { workspaceMessages, workspaceTranslator } from '@/lib/i18n/workspace-text';
import { resolveLocale } from '@/lib/locale-constants';
import { isPmPublicIntakeOpen } from '@/lib/pm/intake/public-switch';

export const dynamic = 'force-dynamic';

interface PageProps {
    params: Promise<{ token: string }>;
    searchParams: Promise<{ lang?: string | string[] }>;
}

export async function generateMetadata({ searchParams }: PageProps): Promise<Metadata> {
    const base: Metadata = { robots: { index: false, follow: false }, referrer: 'no-referrer' };
    if (!isPmPublicIntakeOpen()) return base;
    const t = await workspaceTranslator((await searchParams).lang, 'modules.pm.intake.publicConfirm');
    return { ...base, title: t('heading') };
}

export default async function ConfirmAddressPage({ params, searchParams }: PageProps) {
    if (!isPmPublicIntakeOpen()) notFound();
    const [{ token }, { lang }] = await Promise.all([params, searchParams]);
    const locale = resolveLocale(lang);
    return (
        <NextIntlClientProvider locale={locale} messages={await workspaceMessages(locale, PUBLIC_INTAKE_MESSAGE_PATHS)}>
            <div lang={locale}>
                <ConfirmAddress token={token} />
            </div>
        </NextIntlClientProvider>
    );
}
