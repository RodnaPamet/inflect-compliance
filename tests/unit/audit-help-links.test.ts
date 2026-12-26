/**
 * Each Infleqt Audit Help link opens a guide the help site publishes
 * (Infleqt Audit 5b).
 *
 * The link is an address in the product and the guide is a file in
 * `docs/user/`: nothing else ties them, so a guide renamed or taken off the
 * site's manifest would leave the link pointing at a page that is not there.
 * This reads the same manifest and slug rule the docs build does.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as stage from '../../site/scripts/stage-docs.js';
import { repoRelativeFiles } from '../helpers/repo-files';
import {
    HELP_SITE_ORIGIN,
    auditClientHelpUrl,
    auditFirmHelpUrl,
    frameHelpHref,
} from '@/lib/edition/help-links';
import { SUPPORTED_LOCALES } from '@/lib/locale-constants';

const ROOT = path.resolve(__dirname, '../..');
const listFolder = (folder: string): string[] => repoRelativeFiles().filter((f) => f.startsWith(folder));

type Manifest = { sections: { label: string; group?: string; docs: string[] }[] };
const usersSite = stage.SITES.users;
const usersManifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'site/users/manifest.json'), 'utf8'),
) as Manifest;
const published = new Map(
    stage.manifestDocs(usersManifest, listFolder, usersSite).map((doc) => [`${usersSite.base}/${stage.slugFor(doc)}/`, doc]),
);

/** The site's host, as the Starlight config names it. */
const siteOrigin = (() => {
    const config = fs.readFileSync(path.join(ROOT, 'site/scripts/astro-site.mjs'), 'utf8');
    const m = /const ORIGIN = '([^']+)';/.exec(config);
    return m ? m[1] : null;
})();

describe('Infleqt Audit Help links', () => {
    it('point at the help site the docs build deploys', () => {
        expect(siteOrigin).not.toBeNull();
        expect(HELP_SITE_ORIGIN).toBe(`${siteOrigin}${usersSite.base}`);
    });

    // Every language the product is shown in, so adding one fails here until
    // its link names a page that exists.
    it.each(
        SUPPORTED_LOCALES.flatMap((locale) => {
            const folder = locale === 'en' ? 'docs/user/' : `docs/user/${locale}/`;
            return [
                [`the audit firm guides (${locale})`, auditFirmHelpUrl(locale), `${folder}how-to/audit-firm/`],
                [`the client guides (${locale})`, auditClientHelpUrl(locale), `${folder}how-to/audit-client/`],
            ];
        }),
    )('open %s, a page the help site publishes', (_name, url, folder) => {
        const address = url.slice(siteOrigin!.length);
        const doc = published.get(address);
        expect(doc).toBeDefined();
        expect(doc!.startsWith(folder)).toBe(true);
        expect(fs.existsSync(path.join(ROOT, doc!))).toBe(true);
    });

    it('gives only an audit-edition frame a Help row', () => {
        expect(frameHelpHref('AUDIT', 'bg')).toBe(auditFirmHelpUrl('bg'));
        expect(frameHelpHref('COMPLIANCE', 'bg')).toBeUndefined();
    });

    it('opens the English guides for a language it does not know', () => {
        expect(auditFirmHelpUrl('de')).toBe(auditFirmHelpUrl('en'));
        expect(auditClientHelpUrl('../bg')).toBe(auditClientHelpUrl('en'));
    });
});
