/**
 * A public form's requester confirms their address (Islestone module A9b2;
 * Islestone's `src/app/f/confirm/[token]/page.tsx`, sub-phase 2.6b, same
 * licensor; its owner decision 89): the page the confirmation email links
 * to. Opening it changes nothing (mail scanners follow links); its button
 * POSTs the token. It asks only whether the link still works, which is where
 * the link's workspace is asked for PM, as every public page of a module
 * asks. A link that does not work is told so and gets no button, whatever the
 * reason. Closed with public forms.
 *
 * Its language is the email's, which the link names (`?lang=`), so a link that
 * no longer works is answered in it too. No referrer leaves the page (the
 * token is in its address), and it is not indexed.
 */
import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { notFound } from 'next/navigation';

import { intakeConfirmLinkOpens } from '@/app-layer/usecases/pm/intake-public';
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
    const opens = await intakeConfirmLinkOpens(token);
    return (
        <NextIntlClientProvider locale={locale} messages={await workspaceMessages(locale, PUBLIC_INTAKE_MESSAGE_PATHS)}>
            <div lang={locale}>
                <ConfirmAddress token={token} opens={opens} />
            </div>
        </NextIntlClientProvider>
    );
}
