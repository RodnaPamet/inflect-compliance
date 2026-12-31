/**
 * The product as an app on a phone's home screen (Islestone module 8.5): its
 * web app manifest, and the metadata that links it. The whole product's, not a
 * module's: the Platform's name, colours and icons. The icons are drawn from
 * `src/app/icon.svg`; the maskable one and `src/app/apple-icon.png` are the same
 * drawing without its round corners, which the phone cuts itself.
 *
 * There is no service worker, on purpose: nothing of a workspace is kept on the
 * device, and without a network the browser says so itself.
 *
 * ═══ WHICH PAGES LINK IT ═══
 *
 * Only those a person signs in for, and the sign-in page: their layouts export
 * `installableMetadata`. A page somebody reaches by a link of their own (a trust
 * centre, a shared audit pack, a vendor questionnaire, a request form) does not:
 * put on a home screen, a page with this manifest opens `start_url`, so a shared
 * report would turn into a sign-in page for whoever saved it.
 */
import type { Metadata, MetadataRoute } from 'next';
import { getLocale } from 'next-intl/server';

import type { Locale } from '@/lib/locale-constants';

export const APP_MANIFEST_PATH = '/manifest.webmanifest';

/** Where the "New work item" shortcut leads: a path and no query, which a sign-in on the way would drop. */
export const NEW_WORK_ITEM_SHORTCUT_PATH = '/tenants/new-work-item';

/** `--bg-page` of the dark theme, which a page is rendered in before a theme is chosen. */
export const APP_GROUND = '#001830';

/**
 * The manifest is asked for without cookies, so the language stands in its
 * address. `id` keeps it one app whatever the language.
 */
export async function installableMetadata(): Promise<Metadata> {
    return { manifest: `${APP_MANIFEST_PATH}?lang=${await getLocale()}` };
}

/** `newWorkItem`: the shortcut's words, or null to leave it out. `shortName` stands under the icon, where a launcher cuts what is long. */
export function appManifest(app: { locale: Locale; name: string; shortName: string; newWorkItem: string | null }): MetadataRoute.Manifest {
    return {
        id: '/',
        name: app.name,
        short_name: app.shortName,
        lang: app.locale,
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: APP_GROUND,
        theme_color: APP_GROUND,
        icons: [
            { src: '/app-icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/app-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: '/app-icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        ...(app.newWorkItem === null
            ? {}
            : { shortcuts: [{ name: app.newWorkItem, url: NEW_WORK_ITEM_SHORTCUT_PATH, icons: [{ src: '/app-icon-192.png', sizes: '192x192', type: 'image/png' }] }] }),
    };
}
