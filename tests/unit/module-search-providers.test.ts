/**
 * The palette's map of module search providers (Islestone module A11c) is the
 * manifests' `search`, and each one's API is a registered GET route of its
 * module: the map exists only because the manifests are too heavy for the
 * palette's bundle.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';
import { MODULE_SEARCH_PROVIDERS, moduleSearchPath } from '@/lib/search/module-search';

const API = path.resolve(__dirname, '../../src/app/api/t/[tenantSlug]');

describe('the module search providers', () => {
    it('are the ones the manifests name', () => {
        const named = Object.values(GRANTED_MODULE_MANIFESTS).filter((m) => m.search.length > 0).map((m) => [m.id, m.search]);
        expect(Object.entries(MODULE_SEARCH_PROVIDERS)).toEqual(named);
    });

    it('answer on a registered API of their own module', () => {
        const paths = Object.values(GRANTED_MODULE_MANIFESTS).flatMap((m) => m.search.map((s) => ({ path: moduleSearchPath(s), apis: m.apis })));
        expect(paths.map((p) => p.path)).toEqual(['pm/search', 'pm/search/pages', 'pm/search/files', 'pm/search/page-files']);
        expect(paths.filter((p) => !p.apis.includes(p.path) || !existsSync(path.join(API, p.path, 'route.ts')))).toEqual([]);
    });
});
