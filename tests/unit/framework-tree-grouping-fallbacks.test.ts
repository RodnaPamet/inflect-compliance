/**
 * The framework tree's weaker grouping signals: a requirement with no section
 * and no theme groups by its category, a blank category falls through to the
 * code prefix, a code with no leading segment keeps its whole code as the
 * section, and a requirement that arrives with no sort order sorts as 0. The
 * primary encodings (theme, section, code prefix) are pinned in
 * framework-tree-builder.test.ts.
 */
import {
    buildFrameworkTree,
    sectionKeyOf,
    type BuildableFramework,
    type BuildableRequirement,
} from '@/lib/framework-tree/build';
import type { FrameworkTreeNode } from '@/lib/framework-tree/types';

const FRAMEWORK: BuildableFramework = {
    id: 'fw-cat',
    key: 'CAT',
    name: 'Category Framework',
    version: null,
    kind: 'CUSTOM',
    description: null,
};

function requirement(code: string, extras: Partial<BuildableRequirement> = {}): BuildableRequirement {
    return {
        id: `r-${code}`,
        code,
        title: `Title ${code}`,
        description: null,
        section: null,
        category: null,
        theme: null,
        themeNumber: null,
        sortOrder: 0,
        ...extras,
    };
}

function labels(nodes: readonly FrameworkTreeNode[]): string[] {
    return nodes.map((n) => n.label);
}

describe('grouping by category', () => {
    it('groups requirements with no section or theme under their trimmed category', () => {
        const tree = buildFrameworkTree(FRAMEWORK, [
            requirement('AC-1', { category: ' Access control ', sortOrder: 1 }),
            requirement('AC-2', { category: ' Access control ', sortOrder: 2 }),
            requirement('IR-1', { category: 'Incident response', sortOrder: 3 }),
        ]);
        expect(labels(tree.nodes)).toEqual(['Access control', 'Incident response']);
        expect(labels(tree.nodes[0].children)).toEqual(['AC-1', 'AC-2']);
        expect(tree.totals).toEqual({ sections: 2, requirements: 3, maxDepth: 2 });
    });

    it('names a category section by its key, so a reorder keeps the requirement in it', () => {
        expect(sectionKeyOf({ code: 'AC-1', section: null, theme: null, category: 'Access control' })).toBe(
            'category:Access control',
        );
    });

    it('lets a theme win over a category', () => {
        expect(sectionKeyOf({ code: '5.1', section: null, theme: 'ORGANIZATIONAL', category: 'Access control' })).toBe(
            'theme:ORGANIZATIONAL',
        );
    });

    it('treats a blank category as missing and falls back to the code prefix', () => {
        expect(sectionKeyOf({ code: 'CC6.1', section: null, theme: null, category: '   ' })).toBe('code:CC6');
    });
});

describe('a code with no leading segment', () => {
    it.each([
        ['.5', 'code:.5'],
        ['(a)', 'code:(a)'],
    ])('keeps the whole code %s as its section', (code, key) => {
        expect(sectionKeyOf({ code, section: null, theme: null, category: null })).toBe(key);
    });

    it('shows that code as the section label in the tree', () => {
        const tree = buildFrameworkTree(FRAMEWORK, [requirement('(a)')]);
        expect(labels(tree.nodes)).toEqual(['(a)']);
        expect(labels(tree.nodes[0].children)).toEqual(['(a)']);
    });
});

describe('a requirement that arrives with no sort order', () => {
    // The column is NOT NULL, but the builder is handed rows from more than one
    // reader; one without the field must sort first, as 0, not as NaN.
    const unsorted = (code: string): BuildableRequirement =>
        ({ ...requirement(code), sortOrder: undefined }) as unknown as BuildableRequirement;

    it('sorts first among sibling requirements, keeping their arrival order among themselves', () => {
        const tree = buildFrameworkTree(FRAMEWORK, [
            requirement('CC1.2', { sortOrder: 5 }),
            unsorted('CC1.1'),
            requirement('CC1.3', { sortOrder: 2 }),
            unsorted('CC1.4'),
        ]);
        expect(labels(tree.nodes[0].children)).toEqual(['CC1.1', 'CC1.4', 'CC1.3', 'CC1.2']);
    });

    it('sorts first among the children of a requirement', () => {
        const tree = buildFrameworkTree(FRAMEWORK, [
            requirement('5.1', { theme: 'ORG', sortOrder: 1 }),
            { ...requirement('5.1.2', { theme: 'ORG' }), sortOrder: 9 },
            { ...unsorted('5.1.1'), theme: 'ORG' },
            { ...unsorted('5.1.3'), theme: 'ORG' },
        ]);
        const parent = tree.nodes[0].children[0];
        expect(parent.label).toBe('5.1');
        expect(labels(parent.children)).toEqual(['5.1.1', '5.1.3', '5.1.2']);
        expect(parent.descendantCount).toBe(3);
        expect(tree.totals.maxDepth).toBe(3);
    });
});
