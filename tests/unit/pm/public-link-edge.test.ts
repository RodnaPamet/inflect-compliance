/**
 * The module's public links at the edge, and what closes them (Islestone module 8.4e):
 * the paths the edge opens, the budget it meters them under, the headers it puts on every
 * answer, the deployment's switch, and the constant that is the owner's question 40.
 */
import { isPmPublicLinkPath, isPublicPath, pmPublicLinkRateKey } from '@/lib/auth/guard';
import { publicPicturePath, publicSharePath } from '@/lib/pm/public-links/paths';
import { isPmPublicLinksOpen } from '@/lib/pm/public-links/switch';

const TOKEN = 'k'.repeat(43);
const REF = 'r'.repeat(22);

describe('the edge key of a public link', () => {
    it('is a fixed word, whatever token is asked', () => {
        for (const p of [publicSharePath(TOKEN), publicSharePath('guess'), '/pm-share/', `/pm-share/${TOKEN}/x`]) expect({ p, key: pmPublicLinkRateKey(p) }).toEqual({ p, key: 'pmshare' });
        for (const p of [publicPicturePath(TOKEN, REF), publicPicturePath('guess', 'x'), '/api/pm-share/', `/api/pm-share/${TOKEN}`]) expect({ p, key: pmPublicLinkRateKey(p) }).toEqual({ p, key: 'pmsharepicture' });
    });

    it('leaves every other path alone', () => {
        for (const p of ['/pm-share', `/pm-sharex/${TOKEN}`, '/api/pm-share', `/api/pm-shares/${TOKEN}`, `/t/acme/pm-share/${TOKEN}`, '/api/t/acme/pm/public-links', '/pm-forms/x', '/']) {
            expect({ p, key: pmPublicLinkRateKey(p), is: isPmPublicLinkPath(p) }).toEqual({ p, key: null, is: false });
        }
    });

    it('opens the page and its pictures, and nothing beside them', () => {
        expect(isPublicPath(publicSharePath(TOKEN))).toBe(true);
        expect(isPublicPath(publicPicturePath(TOKEN, REF))).toBe(true);
        for (const p of ['/pm-share', `/pm-sharex/${TOKEN}`, '/api/pm-share', `/api/pm-share/${TOKEN}`, `/api/pm-share/${TOKEN}/pictures`, `/api/pm-share/${TOKEN}/pictures/${REF}/x`, `/api/pm-share/${TOKEN}/files/${REF}`, '/api/t/acme/pm/public-links', '/api/t/acme/pm/projects/p1/public-link']) {
            expect({ p, open: isPublicPath(p) }).toEqual({ p, open: false });
        }
    });
});

describe('what closes public links', () => {
    const saved = { flag: process.env.PM_PUBLIC_LINKS, node: process.env.NODE_ENV };
    const set = (flag: string | undefined, node: string) => {
        if (flag === undefined) delete process.env.PM_PUBLIC_LINKS;
        else process.env.PM_PUBLIC_LINKS = flag;
        (process.env as Record<string, string | undefined>).NODE_ENV = node;
    };
    afterEach(() => {
        set(saved.flag, saved.node!);
        jest.resetModules();
        jest.dontMock('@/lib/pm/public-links/config');
    });

    it("is the deployment's switch: closed in production unless opened, and open elsewhere unless closed", () => {
        const said = [
            [undefined, 'production'],
            ['0', 'production'],
            ['1', 'production'],
            [undefined, 'development'],
            ['0', 'development'],
        ].map(([flag, node]) => {
            set(flag, node!);
            return isPmPublicLinksOpen();
        });
        expect(said).toEqual([false, false, true, true, false]);
    });

    it('is the constant before it, which no deployment can overrule', async () => {
        jest.resetModules();
        jest.doMock('@/lib/pm/public-links/config', () => ({ ...jest.requireActual('@/lib/pm/public-links/config'), PUBLIC_LINKS_OFFERED: false }));
        set('1', 'production');
        const closed = await import('@/lib/pm/public-links/switch');
        expect(closed.isPmPublicLinksOpen()).toBe(false);
        // No door of the module leads to their settings either.
        const { PM_MANIFEST } = (await import('@/lib/modules/pm/manifest')) as unknown as { PM_MANIFEST: { adminNavigation: ReadonlyArray<{ href: string }> } };
        expect(PM_MANIFEST.adminNavigation.length).toBeGreaterThan(0);
        expect(PM_MANIFEST.adminNavigation.filter((n) => n.href.includes('public-links'))).toEqual([]);
    });
});
