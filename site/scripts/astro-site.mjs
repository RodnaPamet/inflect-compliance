// One Astro + Starlight config per site, built from the same parts. Each
// site's own astro.config.mjs (site/users/, site/developers/) calls this with
// its name; content comes from `node scripts/stage-docs.js`, which writes the
// allowlisted docs into that site's src/content/docs/ — generated and
// gitignored. See docs/docs-site.md.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

const require = createRequire(import.meta.url);
const { repoIo, sidebarFrom, sidebarLabel, SITES } = require('./stage-docs.js');

const ORIGIN = 'https://rodnapamet.github.io';

/**
 * @param {'users' | 'developers'} name
 * @param {{ description: string, social?: object[], sidebarEnd?: object[] }} options
 */
export function siteConfig(name, { description, social = [], sidebarEnd = [] }) {
    const site = SITES[name];
    const manifest = JSON.parse(readFileSync(new URL(`../${name}/manifest.json`, import.meta.url), 'utf8'));
    // The same reads the stager makes, so a folder entry expands to the same
    // pages here and a section label prints the same app label.
    const io = repoIo();
    // English is the root language, so every English address stays as it is and
    // a translation lives under its own segment (/bg/).
    const translations = Object.entries(site.translations);
    const inEach = (field) => Object.fromEntries(translations.map(([, t]) => [t.lang, t[field]]));
    return defineConfig({
        site: ORIGIN,
        base: site.base,
        trailingSlash: 'always',
        // An INLINE PostCSS config stops Vite searching upward for one. Without
        // it Vite finds the application's postcss.config.js at the repo root
        // and fails on its Tailwind plugin, which site/ does not install.
        vite: { css: { postcss: {} } },
        integrations: [
            starlight({
                title: translations.length ? { en: site.title, ...inEach('title') } : site.title,
                ...(translations.length && {
                    defaultLocale: 'root',
                    locales: {
                        root: { label: 'English', lang: 'en' },
                        ...Object.fromEntries(translations.map(([segment, t]) => [segment, { label: t.label, lang: t.lang }])),
                    },
                    // Lists only what is translated; see the file itself.
                    routeMiddleware: './src/translated-pages.mjs',
                    customCss: ['./src/language-menu.css'],
                }),
                description,
                social,
                sidebar: [
                    { label: 'Overview', translations: inEach('overview'), link: '/' },
                    ...sidebarFrom(manifest, io.listFolder, sidebarLabel(io, site), site),
                    ...sidebarEnd,
                ],
                credits: false,
            }),
        ],
    });
}

export const OTHER_SITE = {
    users: { label: 'Help for users', link: `${ORIGIN}${SITES.users.base}/` },
    developers: { label: 'Documentation for developers', link: `${ORIGIN}${SITES.developers.base}/` },
};
