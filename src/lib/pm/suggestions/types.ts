/**
 * What the assistant suggested to a person, as the PM module shows it where
 * they asked (Islestone module 6.4c). Client-safe shapes and limits.
 */
import type { ModuleProposalView } from '@/lib/modules/agent-proposal-view';

/** At most this many ids in one read (`GET /pm/suggestions?ids=`). */
export const SUGGESTIONS_MAX = 100;

/**
 * THE OWNER'S ANSWER to "may the person who asked approve the suggestion
 * themselves?" (6.4, question 3), here and nowhere else. `true`: they may, as
 * far as the review queue lets anybody who holds the change's own key and
 * inflect's write. `false`: they read what it would change and who decides it,
 * and only somebody who may open the review queue decides.
 */
export const ASKER_DECIDES: boolean = true;

/** An item a suggestion is about, or the one it made, as its reader may see it now. */
export interface SuggestedItem {
    readonly id: string;
    readonly key: string;
    readonly title: string;
}

/** The project a suggested plan is for, as its reader may see it now (7.1a). */
export interface SuggestedProject {
    readonly id: string;
    readonly keyPrefix: string;
    readonly name: string;
}

export interface SuggestionDto extends ModuleProposalView {
    /** Whether the reader may decide it at all; what the proposal itself asks of them is in its `review`. */
    readonly mayDecide: boolean;
    /** An approved one's change is known to be made. False where it failed, is still being made, or could not be recorded. */
    readonly made: boolean;
    /** Null before a new item is made, and for one the reader may not see. */
    readonly item: SuggestedItem | null;
    /** Only of a plan, which is about a project and makes many items. Absent from a server of the release before. */
    readonly project?: SuggestedProject | null;
}

/** The suggestions among those asked for that are the reader's own, oldest first. Any other is absent. */
export interface SuggestionsDto {
    readonly suggestions: readonly SuggestionDto[];
}
