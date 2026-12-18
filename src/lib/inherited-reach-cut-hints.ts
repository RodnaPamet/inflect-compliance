/**
 * The sentence each inherited-reach bound's banner shows after its "first N"
 * line, as `frameworks.*` message keys — one table per surface, in one place.
 *
 * Two surfaces word the same bounds (`inherited-reach-bounds.ts`):
 *
 *   - the Frameworks LIST's "partly covered from your other frameworks" hint,
 *     which can carry any of the three cuts (`InheritedReachCut`);
 *   - a framework's Coverage tab panel ("Coverage from your other
 *     frameworks"), whose single report can carry only the two read cuts
 *     (`InheritedReportCut`) — the candidate cap is a property of a list
 *     render, not of one framework's report.
 *
 * The sentences differ because the readers differ: the list's speak about a
 * framework's count on a row, the panel's about the requirements listed under
 * it. So each surface has its own keys, but the cause → key decision lives
 * here once, typed exhaustively over the cause union, so a new cut fails `tsc`
 * on both surfaces until it is worded.
 *
 * Keys only, no translator: client-safe, and a page passes them to its own
 * `useTranslations('frameworks')`.
 */
import type { InheritedReachCut, InheritedReportCut } from './inherited-reach-bounds';

/** The Frameworks list's banner, relative to the `frameworks` namespace (#6464). */
export const INHERITED_LIST_CUT_HINT: Readonly<Record<InheritedReachCut, string>> = {
    MAPPING_EDGES: 'list.inheritedTruncatedBy.MAPPING_EDGES',
    REQUIREMENTS: 'list.inheritedTruncatedBy.REQUIREMENTS',
    CANDIDATE_FRAMEWORKS: 'list.inheritedTruncatedBy.CANDIDATE_FRAMEWORKS',
};

/** The Coverage tab panel's banner, relative to the `frameworks` namespace. */
export const INHERITED_PANEL_CUT_HINT: Readonly<Record<InheritedReportCut, string>> = {
    MAPPING_EDGES: 'detail.inherited.truncatedBy.MAPPING_EDGES',
    REQUIREMENTS: 'detail.inherited.truncatedBy.REQUIREMENTS',
};
