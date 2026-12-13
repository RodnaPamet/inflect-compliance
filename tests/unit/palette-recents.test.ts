/**
 * Pure tests for the command-palette recents model.
 *
 * Covers FIFO + dedupe + cap + per-tenant key + load-defence
 * (older blob versions, garbage data, missing fields). The
 * palette wires these via `useLocalStorage`; the React layer
 * isn't tested here.
 */

import {
    MAX_RECENTS,
    RECENTS_STORAGE_PREFIX,
    addRecent,
    loadRecents,
    recentFromHit,
    legacyRecentsStorageKey,
    recentsStorageKey,
    recentsVisibleFor,
    serializeRecents,
    type RecentItem,
} from '@/lib/palette/recents';
import { SEARCH_TYPE_DEFAULTS, type SearchHit, type SearchHitType } from '@/lib/search/types';

function makeItem(
    id: string,
    type: RecentItem['type'] = 'control',
    overrides: Partial<RecentItem> = {},
): RecentItem {
    return {
        type,
        id,
        title: `Item ${id}`,
        href: `/x/${id}`,
        iconKey: 'shield-check',
        lastVisitedAt: 0,
        ...overrides,
    };
}

describe('recentsStorageKey', () => {
    it('uses the documented prefix, the tenant slug and the user id', () => {
        const key = recentsStorageKey('acme-corp', 'user-1');
        expect(key.startsWith(RECENTS_STORAGE_PREFIX)).toBe(true);
        expect(key).toBe(`${RECENTS_STORAGE_PREFIX}:acme-corp:user-1`);
    });

    it('produces distinct keys for distinct slugs', () => {
        expect(recentsStorageKey('a', 'u')).not.toBe(recentsStorageKey('b', 'u'));
    });

    it('produces distinct keys for two people in one workspace', () => {
        // Two people sharing a browser profile must not see each other's
        // recents, which may name a module only one of them holds.
        expect(recentsStorageKey('a', 'u1')).not.toBe(recentsStorageKey('a', 'u2'));
    });

    it('keeps the per-tenant key the palette used before as the legacy key', () => {
        expect(legacyRecentsStorageKey('acme-corp')).toBe(`${RECENTS_STORAGE_PREFIX}:acme-corp`);
        expect(legacyRecentsStorageKey('acme-corp')).not.toBe(recentsStorageKey('acme-corp', 'user-1'));
    });
});

describe('recentsVisibleFor — module recents follow the grant', () => {
    const items = [
        makeItem('c1', 'control', { href: '/t/acme/controls/c1' }),
        makeItem('crm', 'control', { href: '/t/acme/crm/accounts' }),
        makeItem('erp', 'control', { href: '/t/acme/erp/accounting' }),
        makeItem('crm-ish', 'control', { href: '/t/acme/crmish' }),
    ];

    it('hides every module recent when no module is held', () => {
        expect(recentsVisibleFor(items, []).map((r) => r.id)).toEqual(['c1', 'crm-ish']);
    });

    it('shows only the modules that are held', () => {
        expect(recentsVisibleFor(items, ['CRM']).map((r) => r.id)).toEqual(['c1', 'crm', 'crm-ish']);
        expect(recentsVisibleFor(items, ['ERP']).map((r) => r.id)).toEqual(['c1', 'erp', 'crm-ish']);
    });

    it('shows everything when both modules are held', () => {
        expect(recentsVisibleFor(items, ['CRM', 'ERP'])).toHaveLength(4);
    });
});

describe('addRecent — FIFO + dedupe + cap', () => {
    it('prepends a new item to the head', () => {
        const list = [makeItem('a')];
        const out = addRecent(list, makeItem('b'), 1234);
        expect(out.map((r) => r.id)).toEqual(['b', 'a']);
        expect(out[0].lastVisitedAt).toBe(1234);
    });

    it('moves an existing (type, id) pair to the head and updates timestamp', () => {
        const list = [
            makeItem('a', 'control', { lastVisitedAt: 100 }),
            makeItem('b', 'control', { lastVisitedAt: 200 }),
        ];
        const out = addRecent(list, makeItem('a'), 999);
        expect(out.map((r) => r.id)).toEqual(['a', 'b']);
        expect(out[0].lastVisitedAt).toBe(999);
        expect(out).toHaveLength(2); // dedupe — no duplicate "a"
    });

    it('treats a different type with the same id as a separate entry', () => {
        const list = [makeItem('a', 'control')];
        const out = addRecent(list, makeItem('a', 'risk'));
        expect(out).toHaveLength(2);
    });

    it('caps at MAX_RECENTS and drops the oldest', () => {
        const list = Array.from({ length: MAX_RECENTS }, (_, i) =>
            makeItem(`r-${i}`, 'control', { lastVisitedAt: i }),
        );
        const out = addRecent(list, makeItem('new'));
        expect(out).toHaveLength(MAX_RECENTS);
        expect(out[0].id).toBe('new');
        expect(out[out.length - 1].id).toBe(`r-${MAX_RECENTS - 2}`);
    });

    it('does not mutate the input array', () => {
        const list = [makeItem('a')];
        const before = JSON.stringify(list);
        addRecent(list, makeItem('b'));
        expect(JSON.stringify(list)).toBe(before);
    });
});

describe('recentFromHit — adapter shape', () => {
    it('lifts the bare-essentials shape from a SearchHit', () => {
        const hit: SearchHit = {
            type: 'risk',
            id: 'r1',
            title: 'Phishing exposure',
            subtitle: 'tech',
            badge: 'OPEN',
            href: '/t/x/risks/r1',
            score: 99,
            iconKey: 'alert-triangle',
            category: 'Risks',
        };
        expect(recentFromHit(hit)).toEqual({
            type: 'risk',
            id: 'r1',
            title: 'Phishing exposure',
            href: '/t/x/risks/r1',
            iconKey: 'alert-triangle',
        });
    });
});

describe('loadRecents — defensive load', () => {
    function blob(items: RecentItem[]) {
        return { version: 1, items };
    }

    it('returns [] for null / undefined / non-objects', () => {
        expect(loadRecents(null)).toEqual([]);
        expect(loadRecents(undefined)).toEqual([]);
        expect(loadRecents('oops')).toEqual([]);
        expect(loadRecents(42)).toEqual([]);
    });

    it('returns [] when the version is missing or not 1', () => {
        expect(loadRecents({ items: [makeItem('a')] })).toEqual([]);
        expect(loadRecents({ version: 2, items: [makeItem('a')] })).toEqual([]);
    });

    it('returns [] when items is not an array', () => {
        expect(loadRecents({ version: 1, items: 'oops' })).toEqual([]);
    });

    it('drops items missing required fields', () => {
        const out = loadRecents({
            version: 1,
            items: [
                makeItem('a'),
                { type: 'control', id: 'b' }, // missing title/href/iconKey/lastVisitedAt
                makeItem('c'),
            ],
        });
        expect(out.map((r) => r.id)).toEqual(['a', 'c']);
    });

    it('drops items with unknown type or iconKey', () => {
        const out = loadRecents({
            version: 1,
            items: [
                { ...makeItem('bad'), type: 'unknown-kind' as 'control' },
                makeItem('good'),
            ],
        });
        expect(out.map((r) => r.id)).toEqual(['good']);
    });

    it('keeps a recent of EVERY searchable kind, not five of them (#5316)', () => {
        const kinds = Object.keys(SEARCH_TYPE_DEFAULTS) as SearchHitType[];
        expect(kinds).toEqual(expect.arrayContaining(['asset', 'task', 'test']));
        for (const type of kinds) {
            const one = loadRecents({
                version: 1,
                items: [makeItem('x', type, { iconKey: SEARCH_TYPE_DEFAULTS[type].iconKey })],
            });
            expect(one.map((r) => r.type)).toEqual([type]);
        }
    });

    it('rejects non-tenant-scoped href shapes (must start with /)', () => {
        const out = loadRecents({
            version: 1,
            items: [
                { ...makeItem('absolute'), href: 'https://evil.example/' },
                makeItem('good'),
            ],
        });
        expect(out.map((r) => r.id)).toEqual(['good']);
    });

    it('caps load at MAX_RECENTS even when blob has more', () => {
        const items = Array.from({ length: MAX_RECENTS + 5 }, (_, i) => makeItem(`r-${i}`));
        const out = loadRecents(blob(items));
        expect(out).toHaveLength(MAX_RECENTS);
    });
});

describe('serializeRecents — wire shape', () => {
    it('emits a versioned blob with the items', () => {
        const items = [makeItem('a'), makeItem('b')];
        const out = serializeRecents(items);
        expect(out).toEqual({ version: 1, items });
    });

    it('caps the serialised payload to MAX_RECENTS', () => {
        const items = Array.from({ length: MAX_RECENTS + 3 }, (_, i) => makeItem(`r-${i}`));
        const out = serializeRecents(items);
        expect(out.items).toHaveLength(MAX_RECENTS);
    });

    it('round-trips through loadRecents', () => {
        const items = [makeItem('a'), makeItem('b', 'risk')];
        const restored = loadRecents(serializeRecents(items));
        expect(restored).toEqual(items);
    });
});
