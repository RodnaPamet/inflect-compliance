'use client';

/**
 * The UI's texts for client components, fetched as a file of their own (#6877).
 *
 * The root layout used to hand the whole message catalogue to next-intl's server
 * provider, which writes it into the HTML: 2.3 MB of it, 640 KB compressed, on
 * every page that is loaded in full, on the sign-in page, and even in the body of
 * a redirect. Here the browser loads the catalogue as a chunk. Its name changes
 * with its content and it is cached like any other script, so it comes once for
 * each release and the HTML holds the page.
 *
 * The first render is still in the reader's language: the server renders with the
 * same catalogue, and React keeps that HTML on screen until the chunk is there.
 *
 * `messages` is all this leaves out of what next-intl's server provider passes on;
 * the root layout gives the rest (`locale`, `timeZone`, `now`).
 */

import { NextIntlClientProvider } from 'next-intl';
import { use, type ReactNode } from 'react';

import type { Locale } from '@/lib/locale-constants';

type Messages = Record<string, unknown>;

const CATALOGUES: Record<Locale, () => Promise<Messages>> = {
    en: async () => (await import('../../../messages/en.json')).default as Messages,
    bg: async () => (await import('../../../messages/bg.json')).default as Messages,
};

const loading = new Map<Locale, Promise<Messages>>();

/** One promise for each language: `use` needs the same one on every render. */
function catalogue(locale: Locale): Promise<Messages> {
    const known = loading.get(locale);
    if (known) return known;
    const messages = CATALOGUES[locale]();
    loading.set(locale, messages);
    // A chunk that did not arrive (the connection dropped) is asked for again.
    messages.catch(() => loading.delete(locale));
    return messages;
}

export interface MessagesProviderProps {
    locale: Locale;
    timeZone: string;
    now: Date;
    children: ReactNode;
}

export function MessagesProvider({ locale, timeZone, now, children }: MessagesProviderProps) {
    const messages = use(catalogue(locale));
    return (
        <NextIntlClientProvider locale={locale} timeZone={timeZone} now={now} messages={messages}>
            {children}
        </NextIntlClientProvider>
    );
}
