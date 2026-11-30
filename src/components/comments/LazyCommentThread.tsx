'use client';

/**
 * The comment thread (#6037), loaded only when an item's comments are shown.
 *
 * The control, evidence, finding and audit pages import this rather than
 * `CommentThread` itself, so the thread stays out of their First Load JS: it
 * mounts in a tab, a side panel or a sheet the reader opens, and a static
 * import put it in the control routes' shared chunk, over the route budget
 * (`tests/guardrails/bundle-size-budget.test.ts`).
 */
import dynamic from 'next/dynamic';

import { SkeletonCard } from '@/components/ui/skeleton';

export const LazyCommentThread = dynamic(
    () => import('./CommentThread').then((m) => m.CommentThread),
    { loading: () => <SkeletonCard lines={2} />, ssr: false },
);
