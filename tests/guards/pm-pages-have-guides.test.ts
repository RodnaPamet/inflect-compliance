/**
 * Every page of the project module has a guide (Islestone module 9.2). A guide
 * names its page by the `route:` at its head; that the page is there is asked by
 * the help site's build (`site/scripts/stage-docs.js`).
 *
 * The module's guides are held back until its launch (`docs/docs-site.md`, "Held
 * pages"), so nobody would miss one before the day they are published. A new page
 * comes with its guide.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';

/** The module's pages: its own section, its settings, and the forms that anyone with a link may open. */
const PAGE = /^src\/app\/(t\/\[tenantSlug\]\/\(app\)\/(admin\/)?pm|pm-forms)\/(.+\/)?page\.tsx$/;
const GUIDE = /^docs\/user\/guide\/projects(-settings)?\/[^/]+\.md$/;

describe('the guides of the project module', () => {
    it('are one for every page', () => {
        const files = repoRelativeFiles();
        // `src/app/t/[tenantSlug]/(app)/pm/page.tsx` is the route `/t/[tenantSlug]/pm`.
        const routes = files.filter((f) => PAGE.test(f)).map((f) => f.replace(/^src\/app/, '').replace(/\/page\.tsx$/, '').replace(/\/\([^/]+\)/g, ''));
        expect(routes.length).toBeGreaterThan(70);
        const guided = new Set(files.filter((f) => GUIDE.test(f)).map((f) => /^route: (\S+)$/m.exec(readFileSync(path.join(REPO_ROOT, f), 'utf8'))?.[1]));
        expect(routes.filter((route) => !guided.has(route))).toEqual([]);
    });
});
