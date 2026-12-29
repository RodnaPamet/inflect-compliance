/**
 * WHICH ENTRY OF A MENU THE READER IS IN: the one whose address the page's own
 * address continues furthest, so exactly one is marked. `/audits/inventory` lies
 * under `/audits` and is an entry of its own. Whole path parts only: `/test` is not
 * inside `/tests`.
 *
 * Pure.
 */
export function activeHref(pathname: string, hrefs: readonly string[]): string | null {
    const holding = hrefs.filter((href) => pathname === href || pathname.startsWith(`${href}/`));
    return holding.reduce<string | null>((best, href) => (best === null || href.length > best.length ? href : best), null);
}
