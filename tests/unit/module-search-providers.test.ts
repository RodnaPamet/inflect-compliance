/**
 * The palette's map of module search providers (Islestone module A11c) is the
 * manifests' `search`, and each one's API is a registered GET route of its
 * module: the map exists only because the manifests are too heavy for the
 * palette's bundle.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';
import { MODULE_SEARCH_PERMISSION, MODULE_SEARCH_PROVIDERS, moduleSearchPath } from '@/lib/search/module-search';

const API = path.resolve(__dirname, '../../src/app/api/t/[tenantSlug]');

describe('the module search providers', () => {
    it('are the ones the manifests name', () => {
        const named = Object.values(GRANTED_MODULE_MANIFESTS).filter((m) => m.search.length > 0).map((m) => [m.id, m.search]);
        expect(Object.entries(MODULE_SEARCH_PROVIDERS)).toEqual(named);
    });

    it('answer on a registered API of their own module', () => {
        const paths = Object.values(GRANTED_MODULE_MANIFESTS).flatMap((m) => m.search.map((s) => ({ path: moduleSearchPath(s), apis: m.apis })));
        expect(paths.map((p) => p.path)).toEqual(['crm/search/quick', 'erp/search/quick', 'pm/search', 'pm/search/pages', 'pm/search/files', 'pm/search/page-files']);
        expect(paths.filter((p) => !p.apis.includes(p.path) || !existsSync(path.join(API, p.path, 'route.ts')))).toEqual([]);
    });

    it('are asked only for a person holding a key their route asks', () => {
        // A refused request writes an audit row, so the palette must know the keys.
        for (const [module, keys] of Object.entries(MODULE_SEARCH_PERMISSION)) {
            for (const provider of MODULE_SEARCH_PROVIDERS[module as 'CRM'] ?? []) {
                const route = readFileSync(path.join(API, moduleSearchPath(provider), 'route.ts'), 'utf8');
                const asked = [...route.matchAll(/require(?:Any)?Permission<[^(]*>\(\[?([^\])]+?)\]?, async/g)].map((m) => m[1]);
                expect(asked).toEqual([keys.map((key) => `'${key}'`).join(', ')]);
            }
        }
        expect(MODULE_SEARCH_PERMISSION).toEqual({ CRM: ['crm.view'], ERP: ['erp_inventory.view', 'erp_accounting.view'] });
    });
});
