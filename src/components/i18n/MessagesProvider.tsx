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
 * The page takes no tap until then, so its head names the chunk (`TextsScript`) and
 * the browser loads it with the other scripts.
 *
 * A page outside a workspace and an organization reads few texts, and is handed
 * those (`texts`, `src/lib/i18n/page-catalogue.ts`): somebody who only signs in, or
 * opens a shared link, does not load the product's.
 *
 * `messages` is all this leaves out of what next-intl's server provider passes on;
 * the root layout gives the rest (`locale`, `timeZone`, `now`).
 */

import { NextIntlClientProvider } from 'next-intl';
import { use, type ReactNode } from 'react';

import type { Messages } from '@/lib/i18n/pick-messages';
import type { Locale } from '@/lib/locale-constants';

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
    /** The few texts of a public page. Left out, the whole catalogue is loaded. */
    texts?: Messages;
    children: ReactNode;
}

export function MessagesProvider({ locale, timeZone, now, texts, children }: MessagesProviderProps) {
    const messages = texts ?? use(catalogue(locale));
    return (
        <NextIntlClientProvider locale={locale} timeZone={timeZone} now={now} messages={messages}>
            {children}
        </NextIntlClientProvider>
    );
}
