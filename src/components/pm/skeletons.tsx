'use client';

/**
 * The placeholders of the module's pages, drawn in the browser.
 *
 * A page's `loading.tsx` is part of every answer that opens the page. Drawn on the server, a
 * table of placeholders is about 38 KB of it: more than the page itself, on every visit. From
 * here the answer only names the placeholder. The module's `loading.tsx` files take them from
 * this file (`tests/guards/pm-links-fetch-nothing-ahead.test.ts`).
 */
export { Skeleton, SkeletonCard, SkeletonDataTable, SkeletonDetailPage, SkeletonDetailTabs } from '@/components/ui/skeleton';
