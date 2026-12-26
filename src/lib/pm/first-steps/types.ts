/**
 * A workspace's first steps on My Work (Islestone module 8.2): the shape the
 * server page hands its card. Client-safe.
 */

/** The five, in the order they are shown. */
export const FIRST_STEPS = ['project', 'item', 'people', 'import', 'view'] as const;

export type FirstStepId = (typeof FIRST_STEPS)[number];

export interface FirstStep {
    id: FirstStepId;
    /** The thing exists in the workspace. */
    done: boolean;
}

/** What My Work shows a person who is not past their first steps. */
export interface FirstStepsData {
    /** Only the steps this person may take. */
    steps: readonly FirstStep[];
    /** This person may make the sample project, and delete it. */
    offerSample: boolean;
    /** The key prefix of the workspace's sample project, where one is live. */
    sampleKeyPrefix: string | null;
}
