/**
 * The product on a phone's home screen (Islestone module 8.5): its web app manifest.
 *
 *   1. It speaks the language its address names, and is one app in both.
 *   2. "New work item" stands in it only where the deployment opens the PM module to some workspace,
 *      and never for the audit edition, which has no modules.
 *   3. Its icons are there, in the sizes it says.
 *   4. Only pages a person signs in for link it (`src/lib/app-manifest.ts` says why).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { MetadataRoute } from 'next';
import { NextRequest } from 'next/server';

jest.mock('next-intl/server', () => ({ getLocale: async () => 'bg' }));

import { GET } from '@/app/manifest.webmanifest/route';
import { NEW_WORK_ITEM_SHORTCUT_PATH, installableMetadata } from '@/lib/app-manifest';

import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';

const KEYS = ['MODULE_PREVIEW_PM_TENANTS', 'AUDIT_EDITION_HOSTS'] as const;
const saved = KEYS.map((k) => [k, process.env[k]] as const);
beforeEach(() => {
    process.env.MODULE_PREVIEW_PM_TENANTS = 'acme';
    delete process.env.AUDIT_EDITION_HOSTS;
});
afterAll(() => {
    for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
});

async function manifest(query = '', host = 'app.example.test'): Promise<{ res: Response; body: MetadataRoute.Manifest }> {
    const res = await GET(new NextRequest(`https://${host}/manifest.webmanifest${query}`, { headers: { host } }));
    return { res, body: (await res.json()) as MetadataRoute.Manifest };
}

describe('the web app manifest', () => {
    it('opens the product as an app of its own, from its front door', async () => {
        const { res, body } = await manifest();
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toMatch(/^application\/manifest\+json/);
        expect(res.headers.get('set-cookie')).toBeNull();
        expect(body).toMatchObject({ id: '/', start_url: '/', scope: '/', display: 'standalone', name: 'Inflect Compliance', short_name: 'Inflect', lang: 'en' });
    });

    it.each([
        ['?lang=en', 'en', 'New work item'],
        ['?lang=bg', 'bg', 'Нов работен елемент'],
        ['?lang=xx', 'en', 'New work item'],
    ])('speaks the language of its address (%s), and stays one app', async (query, lang, shortcut) => {
        const { body } = await manifest(query);
        expect([body.id, body.lang]).toEqual(['/', lang]);
        expect(body.shortcuts?.map((s) => [s.name, s.url])).toEqual([[shortcut, NEW_WORK_ITEM_SHORTCUT_PATH]]);
    });

    it('offers no shortcut where the deployment opens the module to nobody', async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = '';
        expect((await manifest()).body.shortcuts).toBeUndefined();
    });

    it('bears the audit edition’s name on its host, and no shortcut into a module', async () => {
        process.env.AUDIT_EDITION_HOSTS = 'audit.example.test';
        const { body } = await manifest('', 'audit.example.test');
        expect([body.name, body.short_name, body.shortcuts]).toEqual(['Infleqt Audit', 'Infleqt Audit', undefined]);
    });

    it('names icons that exist, in the sizes it says, one of them for a launcher that cuts its own shape', async () => {
        const { body } = await manifest();
        const icons = [...(body.icons ?? []), ...(body.shortcuts ?? []).flatMap((s) => s.icons ?? [])];
        expect(icons.length).toBeGreaterThan(3);
        expect(new Set(icons.map((i) => i.sizes))).toEqual(new Set(['192x192', '512x512']));
        expect(icons.some((i) => i.purpose === 'maskable')).toBe(true);
        for (const icon of icons) {
            const png = readFileSync(path.join(REPO_ROOT, 'public', icon.src));
            // A PNG's width and height, in its first chunk.
            expect([icon.src, `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`]).toEqual([icon.src, icon.sizes]);
        }
    });

    it('is linked in the language the page is read in', async () => {
        expect(await installableMetadata()).toEqual({ manifest: '/manifest.webmanifest?lang=bg' });
    });

    it('is linked by the signed-in layouts and the sign-in page, and by no page that is opened by a link of its own', () => {
        const links = repoRelativeFiles().filter((f) => /^src\/app\/.*\.tsx$/.test(f) && readFileSync(path.join(REPO_ROOT, f), 'utf8').includes('installableMetadata'));
        expect(links.sort()).toEqual(['src/app/login/layout.tsx', 'src/app/org/[orgSlug]/layout.tsx', 'src/app/t/[tenantSlug]/layout.tsx', 'src/app/tenants/layout.tsx']);
    });
});
