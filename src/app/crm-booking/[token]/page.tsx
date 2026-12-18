/**
 * A customer's CRM booking link (Inflect Business P08.3d): confirm a held
 * time, move a confirmed meeting to another offered time, or cancel it, by
 * the single-use link a seller passed on.
 *
 * OUTSIDE the `(app)` group, so no app shell and no session: `/crm-booking/`
 * is a public path in `src/lib/auth/guard.ts`, rate-limited per address at
 * the edge. On the server the page asks only what the API asks first:
 * whether the link opens at all (a live link, in a workspace that still
 * holds CRM, whose host may still read it), and the workspace's default
 * language, because the customer is outside the workspace and the product
 * knows no language of theirs. A link that opens nothing says so and reads
 * nothing more. Everything about the booking is read in the browser from
 * `/api/crm-booking/<token>`, which answers one 404 for every link it will
 * not open.
 *
 * No referrer leaves the page (the token is in its address), and it is not
 * indexed.
 */
import type { Metadata } from 'next';
import { cache } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale } from 'next-intl/server';

import { readCrmBookingLinkPage } from '@/app-layer/usecases/crm/booking-public';
import { workspaceMessages, workspaceTranslator } from '@/lib/i18n/workspace-text';

import BookingLinkClient from './BookingLinkClient';
import { BOOKING_LINK_MESSAGE_PATHS } from './booking-link-messages';

export const dynamic = 'force-dynamic';

/** One check of the link per request, shared by the title and the page. */
const linkPage = cache((token: string) => readCrmBookingLinkPage(token));

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
    const { token } = await params;
    const t = await workspaceTranslator((await linkPage(token)).locale, 'modules.crm.bookingLink');
    return {
        title: t('pageTitle'),
        robots: { index: false, follow: false },
        referrer: 'no-referrer',
    };
}

export default async function CrmBookingLinkPage({ params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    const [{ opens, locale }, viewerLocale] = await Promise.all([linkPage(token), getLocale()]);
    const client = <BookingLinkClient token={token} opens={opens} />;
    if (locale === viewerLocale) return client;
    const messages = await workspaceMessages(locale, BOOKING_LINK_MESSAGE_PATHS);
    return (
        <NextIntlClientProvider locale={locale} messages={messages}>
            {client}
        </NextIntlClientProvider>
    );
}
