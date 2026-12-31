/**
 * A page of the app reached from a public page without a page load has only
 * that page's texts: it must load again and show nothing until then, and never
 * do either where the texts are all there.
 */
import { render, screen } from '@testing-library/react';

import OrganizationTreeLayout from '@/app/org/layout';
import WorkspaceTreeLayout from '@/app/t/layout';
import { CatalogueScope, RequireFullCatalogue } from '@/components/i18n/full-catalogue';

const reload = jest.fn();
const page = <RequireFullCatalogue reload={reload}><p>Controls</p></RequireFullCatalogue>;
beforeEach(() => reload.mockClear());

it('loads the page again, once, and shows nothing, with a public page\'s texts', () => {
    const { rerender } = render(<CatalogueScope partial>{page}</CatalogueScope>);
    rerender(<CatalogueScope partial>{page}</CatalogueScope>);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Controls')).toBeNull();
});

it.each([['with every text', <CatalogueScope key="a" partial={false}>{page}</CatalogueScope>], ['where nothing says otherwise', page]])('shows the page %s', (_when, tree) => {
    render(tree);
    expect(screen.getByText('Controls')).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
});

// The layout of each whole tree, so no page below it can be reached around it.
it.each([['a workspace', WorkspaceTreeLayout], ['an organization', OrganizationTreeLayout]])('is around every page of %s', (_of, layout) => {
    expect(layout({ children: 'page' })).toMatchObject({ type: RequireFullCatalogue, props: { children: 'page' } });
});
