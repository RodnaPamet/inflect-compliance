/** Which entry of a menu is marked: one, the most exact. */
import { activeHref } from '@/lib/nav/active-href';

const MENU = ['/t/a/dashboard', '/t/a/audits', '/t/a/audits/inventory', '/t/a/tests'];

it.each([
    ['/t/a/audits', '/t/a/audits'],
    ['/t/a/audits/inventory', '/t/a/audits/inventory'],
    ['/t/a/audits/datasets/new', '/t/a/audits'],
    ['/t/a/audits/inventory/counts/1', '/t/a/audits/inventory'],
    ['/t/a/audits/inventory/valuation/1', '/t/a/audits/inventory'],
    // A whole part of the path, not some of its letters.
    ['/t/a/audits/inventory-x', '/t/a/audits'],
    ['/t/a/test', null],
    ['/t/a', null],
])('%s is in %s', (pathname, href) => {
    expect(activeHref(pathname, MENU)).toBe(href);
    expect(activeHref(pathname, [...MENU].reverse())).toBe(href);
});
