'use client';

import { useTranslations } from 'next-intl';

import { InlineNotice } from '@/components/ui/inline-notice';
import { TruncationBanner } from '@/components/ui/TruncationBanner';
import { MAPPING_DEPTH_CUT_HINT, MAPPING_REPORT_CUT_HINT } from '@/lib/inherited-reach-cut-hints';
import {
    MAPPING_REPORT_CUTS,
    MAPPING_REPORT_CUT_CAP,
    MAPPING_WALK_MAX_DEPTH,
    type MappingReportCut,
} from '@/lib/mapping-report-bounds';

/**
 * What a mapping report (a requirement's traceability, "Compare with…") could
 * not show: one `TruncationBanner` per read that stopped at its bound, with
 * that bound's limit, and a notice when the walk itself stopped at its depth
 * bound with a mapping one hop further (`depthLimited`).
 *
 * The depth notice is not a `TruncationBanner`: that banner leads with "the
 * first N results", and a walk cut at a depth cut no row count. It says the
 * depth instead — the report's own `maxDepth`, falling back to the constant
 * the server passes — and nothing at all when the marker is false.
 */
export function MappingReportCuts({
    depthLimited,
    maxDepth,
    truncatedBy,
    idPrefix,
}: {
    depthLimited: boolean;
    maxDepth?: number;
    truncatedBy?: readonly MappingReportCut[];
    /** Distinguishes the two reports' test ids. */
    idPrefix: string;
}) {
    const t = useTranslations('frameworks');
    // Only causes the table words, each once, in the bounds' own order.
    const cuts = MAPPING_REPORT_CUTS.filter((cut) => (truncatedBy ?? []).includes(cut));

    if (!depthLimited && cuts.length === 0) return null;
    return (
        <div className="space-y-tight">
            {cuts.map((cut) => (
                <div key={cut} data-testid={`${idPrefix}-cut-${cut}`}>
                    {/* Only FINDINGS counts rows the report lists. */}
                    <TruncationBanner
                        truncated
                        cap={MAPPING_REPORT_CUT_CAP[cut]}
                        lead={cut === 'FINDINGS' ? 'results' : 'limit'}
                        hint={t(MAPPING_REPORT_CUT_HINT[cut])}
                    />
                </div>
            ))}
            {depthLimited && (
                <InlineNotice variant="warning" data-testid={`${idPrefix}-depth-limited`}>
                    <p>{t(MAPPING_DEPTH_CUT_HINT, { depth: maxDepth ?? MAPPING_WALK_MAX_DEPTH })}</p>
                </InlineNotice>
            )}
        </div>
    );
}
