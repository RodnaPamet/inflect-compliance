/**
 * Where "back" goes, resolved by the pure `resolveBackDestination`: an override
 * wins, then a referrer that is neither a sibling nor below the page, then the
 * IA-canonical parent, and otherwise no link at all (never a descending one).
 */
import { resolveBackDestination, type BackDestinationInput } from '@/lib/nav/back-destination';

const T = '/t/acme';

function input(overrides: Partial<BackDestinationInput>): BackDestinationInput {
    return {
        pathname: `${T}/assets/a1`,
        referrer: null,
        tenantSlug: 'acme',
        labelFor: (p) => `label:${p}`,
        labelForKey: (k) => `key:${k}`,
        ...overrides,
    };
}

describe('resolveBackDestination', () => {
    it('returns an explicit override before reading anything else, even with no tenant', () => {
        const override = { href: '/somewhere', label: 'Somewhere' };
        expect(resolveBackDestination(input({ override, tenantSlug: null, referrer: `${T}/risks` }))).toBe(override);
    });

    it('returns no link outside a tenant', () => {
        expect(resolveBackDestination(input({ tenantSlug: null, referrer: `${T}/risks` }))).toBeNull();
    });

    it('goes back to an unrelated referrer, labelled by the referrer', () => {
        expect(resolveBackDestination(input({ referrer: `${T}/risks` }))).toEqual({
            href: `${T}/risks`,
            label: `label:${T}/risks`,
        });
    });

    it('names the canonical parent by its own name when the reader came from it', () => {
        expect(resolveBackDestination(input({ pathname: `${T}/admin/pm/import/i1`, referrer: `${T}/admin/pm/import` }))).toEqual({
            href: `${T}/admin/pm/import`,
            label: 'key:parentLabels.pmImports',
        });
    });

    it('falls back to the canonical parent when there is no referrer', () => {
        expect(resolveBackDestination(input({ referrer: null }))).toEqual({
            href: `${T}/assets`,
            label: 'key:sections.assets',
        });
    });

    it('ignores a referrer equal to the page itself', () => {
        expect(resolveBackDestination(input({ referrer: `${T}/assets/a1` }))).toEqual({
            href: `${T}/assets`,
            label: 'key:sections.assets',
        });
    });

    it('goes to the shared parent instead of sideways to a sibling', () => {
        expect(resolveBackDestination(input({ referrer: `${T}/assets/a2` }))).toEqual({
            href: `${T}/assets`,
            label: 'key:sections.assets',
        });
    });

    it('goes to the parent rather than down to a page below this one', () => {
        expect(
            resolveBackDestination(input({ pathname: `${T}/controls/c1`, referrer: `${T}/controls/c1/tests/p1` })),
        ).toEqual({ href: `${T}/controls`, label: 'key:sections.controls' });
    });

    it('with no fallback, uses the referrer when it is a legitimate one', () => {
        expect(resolveBackDestination(input({ noFallback: true, referrer: `${T}/risks` }))).toEqual({
            href: `${T}/risks`,
            label: `label:${T}/risks`,
        });
    });

    it('with no fallback and no referrer, renders no link', () => {
        expect(resolveBackDestination(input({ noFallback: true, referrer: null }))).toBeNull();
    });

    it('with no fallback, still refuses a descending referrer and then renders no link', () => {
        expect(
            resolveBackDestination(
                input({ noFallback: true, pathname: `${T}/controls/c1`, referrer: `${T}/controls/c1/tests/p1` }),
            ),
        ).toBeNull();
    });

    it('renders no link to a parent this workspace is not offered, and still goes back to where it came from', () => {
        const offers = (href: string) => href !== `${T}/assets`;
        expect(resolveBackDestination(input({ offers }))).toBeNull();
        expect(resolveBackDestination(input({ offers, referrer: `${T}/risks` }))?.href).toBe(`${T}/risks`);
        expect(resolveBackDestination(input({ offers: () => true }))?.href).toBe(`${T}/assets`);
    });

    it("where the parent is not offered, takes the nearest place of the page's own trail that is, then the nearest parent above", () => {
        const trail = [{ href: `${T}/frameworks`, label: 'Frameworks' }, { href: `${T}/risks/r1`, label: 'Risk 1' }, { href: `${T}/vendors/v1`, label: 'Vendor 1' }];
        const offers = (href: string) => ![`${T}/assets`, `${T}/vendors/v1`].includes(href);
        expect(resolveBackDestination(input({ offers, trail }))).toEqual({ href: `${T}/risks/r1`, label: 'Risk 1' });
        // An offered parent stays the way up, whatever the trail says.
        expect(resolveBackDestination(input({ trail }))?.href).toBe(`${T}/assets`);
        const report = { pathname: `${T}/pm/projects/BRG/status/reports`, referrer: null };
        expect(resolveBackDestination(input({ ...report, offers: (href) => href !== `${T}/pm/projects/BRG/status` }))?.href).toBe(`${T}/pm/projects/BRG`);
        expect(resolveBackDestination(input({ ...report, offers: () => false }))).toBeNull();
    });

    it('renders no link for a page with no canonical parent and no referrer', () => {
        expect(resolveBackDestination(input({ pathname: `${T}/no-such-section/x`, referrer: null }))).toBeNull();
    });
});
