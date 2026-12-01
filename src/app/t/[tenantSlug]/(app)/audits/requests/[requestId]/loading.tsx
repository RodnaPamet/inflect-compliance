import { SkeletonDetailPage } from '@/components/ui/skeleton';

/**
 * Evidence request loading skeleton (#6039) — instant route-change feedback,
 * matching the detail layout, which has no tabs.
 */
export default function EvidenceRequestLoading() {
    return <SkeletonDetailPage />;
}
