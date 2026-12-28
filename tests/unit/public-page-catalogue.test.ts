/**
 * A page outside a workspace and an organization is sent its own texts, not
 * every text of the product (`src/lib/i18n/page-catalogue.ts`). Three things
 * must hold:
 *   - what it is sent carries every namespace such a page, and the root around
 *     it, reads: a missing one shows a key where a sentence should be;
 *   - it stays small, in both languages;
 *   - every other page, and any the server cannot name, still gets it all.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { reachFrom } from '../helpers/client-import-graph';
import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import { needsFullCatalogue, PUBLIC_PAGE_MESSAGE_PATHS } from '@/lib/i18n/page-catalogue';
import { pickMessages, type Messages } from '@/lib/i18n/pick-messages';

const FULL_TREES = ['src/app/t/', 'src/app/org/'];
const files = repoRelativeFiles().filter((f) => /^src\/app\/.*\.tsx$/.test(f));
const publicFiles = files.filter((f) => !FULL_TREES.some((tree) => f.startsWith(tree)));
const catalogue = (locale: string) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, `messages/${locale}.json`), 'utf8')) as Messages;
const covered = (ns: string) => PUBLIC_PAGE_MESSAGE_PATHS.some((p) => ns === p || ns.startsWith(`${p}.`));

/** Every namespace a source file reads, or what it passed where that is no plain name. */
function namespacesOf(source: string): string[] {
    return [...codeOf(source).matchAll(/\buse(?:Translations|Messages)\(\s*([^)]*?)\s*\)/g)].map((m) => /^(['"])([^'"]+)\1$/.exec(m[1]!)?.[2] ?? `not a name: (${m[1]})`);
}

describe('the texts a public page is sent', () => {
    it('are every one that it, and the root around it, reads', () => {
        const reach = reachFrom(publicFiles.map((f) => path.join(REPO_ROOT, f)));
        const missing: string[] = [];
        let read = 0;
        for (const file of reach.reached.keys()) {
            for (const ns of namespacesOf(fs.readFileSync(file, 'utf8'))) {
                read++;
                if (!covered(ns)) missing.push(`${ns}: ${reach.via(file)}`);
            }
        }
        // The sign-in page and the root's providers at least: a walk that found nothing would check nothing.
        expect(publicFiles).toEqual(expect.arrayContaining(['src/app/login/page.tsx', 'src/app/providers.tsx', 'src/app/error.tsx']));
        expect(read).toBeGreaterThan(20);
        expect(missing).toEqual([]);
    });

    it('reads a namespace the walk cannot name as missing', () => {
        expect(namespacesOf(`useTranslations('login'); useTranslations(ns); useTranslations(); useMessages()`).map(covered)).toEqual([true, false, false, false]);
    });

    it.each(['en', 'bg'])('are found in the %s catalogue, and are a small part of it', (locale) => {
        const all = catalogue(locale);
        const sent = pickMessages(all, PUBLIC_PAGE_MESSAGE_PATHS);
        const at = (o: unknown, dotted: string) => dotted.split('.').reduce<unknown>((x, k) => (x as Messages | undefined)?.[k], o);
        for (const p of PUBLIC_PAGE_MESSAGE_PATHS) {
            expect([p, at(sent, p)]).toEqual([p, at(all, p) ?? 'missing']);
        }
        expect(Buffer.byteLength(JSON.stringify(sent), 'utf8')).toBeLessThan(120_000);
    });
});

describe('which pages get every text', () => {
    it.each(['/t/acme/dashboard', '/t/acme', '/org/acme/tenants', '/t', '/org', null, undefined, ''])('%s does', (pathname) => {
        expect(needsFullCatalogue(pathname)).toBe(true);
    });

    it.each(['/login', '/invite/abc', '/tenants', '/account/profile', '/trust/acme', '/organizations', '/'])('%s does not', (pathname) => {
        expect(needsFullCatalogue(pathname)).toBe(false);
    });
});
