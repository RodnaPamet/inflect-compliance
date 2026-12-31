/**
 * What a translated language's pages list. Starlight gives every language the
 * whole sidebar and fills it with English pages wherever a translation is
 * missing, so a Bulgarian reader of eleven guides would be handed more than a
 * hundred English links. Here a language lists only what is written in it: the
 * sidebar, the previous/next links and the site search.
 *
 * An English page opened under `/bg/` is still served, in English under a
 * notice saying so, because the language menu leads there from any English
 * page. It is kept out of the Bulgarian search and marked `noindex`, so a
 * search engine keeps the English address as its only one.
 */
import { defineRouteMiddleware } from '@astrojs/starlight/route-data';
import { getCollection } from 'astro:content';

const base = import.meta.env.BASE_URL.replace(/\/$/, '');
const translated = new Set((await getCollection('docs')).map((doc) => `${base}/${doc.id}/`));

const listed = (entries) =>
    entries.flatMap((entry) => {
        if (entry.type === 'link') return translated.has(entry.href) ? [entry] : [];
        const inside = listed(entry.entries);
        // Few enough to show at once: the English sections open one at a time.
        return inside.length ? [{ ...entry, collapsed: false, entries: inside }] : [];
    });

const links = (entries) => entries.flatMap((entry) => (entry.type === 'link' ? [entry] : links(entry.entries)));

export const onRequest = defineRouteMiddleware(({ locals }) => {
    const route = locals.starlightRoute;
    if (!route.locale) return;
    route.sidebar = listed(route.sidebar);
    const order = links(route.sidebar);
    const at = order.findIndex((link) => link.isCurrent);
    route.pagination = { prev: order[at - 1], next: at === -1 ? undefined : order[at + 1] };
    if (route.isFallback) {
        route.entry.data.pagefind = false;
        route.head.push({ tag: 'meta', attrs: { name: 'robots', content: 'noindex' } });
    }
});
