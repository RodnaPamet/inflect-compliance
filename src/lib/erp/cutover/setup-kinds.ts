import type { ErpArea } from './areas';

/**
 * FULL is a move from a former system. BY_HAND is the shorter one, for a
 * company that brings no records over and uploads its own files: it
 * leaves out only the lines about a former system, about waiting programs and
 * about channels nobody uses. What makes a return right (the accountant's review
 * of the rules, two people per return) is asked elsewhere and is the same.
 */
export const ERP_CUTOVER_SETUP_KINDS = ['FULL', 'BY_HAND'] as const;
export type ErpCutoverSetupKind = (typeof ERP_CUTOVER_SETUP_KINDS)[number];

/** Nothing here pays anybody, pays staff or moves goods. */
export const ERP_BY_HAND_AREAS = ['SALES', 'FILINGS'] as const satisfies readonly ErpArea[];

export type ErpByHandRefusal = 'ERP_CUTOVER_BY_HAND_AREAS' | 'ERP_CUTOVER_BY_HAND_FORMER' | 'ERP_CUTOVER_BY_HAND_CRM';

/** Why the shorter set-up does not fit the move, or null. */
export function byHandRefusal(move: { areas: readonly ErpArea[]; formerSystem: boolean; withCrm: boolean }): ErpByHandRefusal | null {
    if (!move.areas.every((a) => (ERP_BY_HAND_AREAS as readonly string[]).includes(a))) return 'ERP_CUTOVER_BY_HAND_AREAS';
    if (move.formerSystem) return 'ERP_CUTOVER_BY_HAND_FORMER';
    return move.withCrm ? 'ERP_CUTOVER_BY_HAND_CRM' : null;
}
