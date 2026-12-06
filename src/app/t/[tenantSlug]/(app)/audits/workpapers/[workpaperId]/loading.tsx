import { SkeletonDetailPage } from '@/components/ui/skeleton';

/**
 * Workpaper detail loading skeleton (#6034) — instant route-change feedback (no
 * blank screen while the server resolves the page). Matches the detail layout,
 * which has no tabs.
 */
export default function WorkpaperDetailLoading() {
    return <SkeletonDetailPage />;
}
