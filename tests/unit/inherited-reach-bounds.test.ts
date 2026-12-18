/**
 * Which bound cut the Frameworks list's inherited-reach hint (#6464).
 *
 * `summariseInheritedReach` ORs three bounds into `truncated`; the banner now
 * names each one that fired, with its own limit. `inheritedReachCutsOf` is the
 * one place that decides which, so each cause is held here on its own, with
 * the case that nothing fired and the case that two did.
 */
import { MAPPING_EDGE_CAP } from '@/lib/mapping-edge-cap';
import {
    INHERITED_REACH_CANDIDATE_CAP,
    INHERITED_REACH_CUT_CAP,
    INHERITED_REACH_CUTS,
    INHERITED_REQUIREMENT_CAP,
    inheritedReachCutsOf,
} from '@/lib/inherited-reach-bounds';

describe('inheritedReachCutsOf', () => {
    it('nothing cut is an empty list', () => {
        expect(inheritedReachCutsOf(3, 3, [[], [], []])).toEqual([]);
        expect(inheritedReachCutsOf(0, 0, [])).toEqual([]);
    });

    it('a counted report cut at its mapping edges names MAPPING_EDGES', () => {
        expect(inheritedReachCutsOf(2, 2, [[], ['MAPPING_EDGES']])).toEqual(['MAPPING_EDGES']);
    });

    it('a counted report cut at its requirements names REQUIREMENTS', () => {
        expect(inheritedReachCutsOf(1, 1, [['REQUIREMENTS']])).toEqual(['REQUIREMENTS']);
    });

    it('more candidates than were worked out names CANDIDATE_FRAMEWORKS', () => {
        expect(inheritedReachCutsOf(13, 12, [[], []])).toEqual(['CANDIDATE_FRAMEWORKS']);
    });

    it('several bounds are each named once, in the banner order', () => {
        expect(
            inheritedReachCutsOf(20, 12, [['REQUIREMENTS'], ['MAPPING_EDGES', 'REQUIREMENTS'], ['MAPPING_EDGES']]),
        ).toEqual(['MAPPING_EDGES', 'REQUIREMENTS', 'CANDIDATE_FRAMEWORKS']);
    });

    it('each bound carries the limit the server applies', () => {
        expect(INHERITED_REACH_CUT_CAP).toEqual({
            MAPPING_EDGES: MAPPING_EDGE_CAP,
            REQUIREMENTS: INHERITED_REQUIREMENT_CAP,
            CANDIDATE_FRAMEWORKS: INHERITED_REACH_CANDIDATE_CAP,
        });
        expect([MAPPING_EDGE_CAP, INHERITED_REQUIREMENT_CAP, INHERITED_REACH_CANDIDATE_CAP]).toEqual([2000, 2000, 12]);
        expect(Object.keys(INHERITED_REACH_CUT_CAP).sort()).toEqual([...INHERITED_REACH_CUTS].sort());
    });
});
