/**
 * Public links in numbers, and the one place that says whether the product has them
 * (Islestone module 8.4e; plan 4.3 of phase 8). Client-safe.
 *
 * `PUBLIC_LINKS_OFFERED` is the owner's question 40, "may a roadmap or a page be shown
 * to anyone with a link?", built on its recommended answer: yes, off until an Owner of
 * the module turns it on for their workspace, and always with an end. If the answer is
 * no, this becomes `false`, and that is all: no address opens, none can be made, and no
 * page speaks of them, whatever a deployment or a workspace has switched on.
 */
export const PUBLIC_LINKS_OFFERED: boolean = true;

/** How many days from today a link opens unless the person choosing says otherwise. */
export const PUBLIC_LINK_DEFAULT_DAYS = 30;
/** The most days from today a link may open: nothing is public for good. */
export const PUBLIC_LINK_MAX_DAYS = 365;
/** The links one workspace may have at once, so that a person can read the list of them. */
export const PUBLIC_LINKS_PER_WORKSPACE = 200;
