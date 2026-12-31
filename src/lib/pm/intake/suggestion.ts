/**
 * What of an AI model's suggestion the "Accept" dialog opens with (roadmap 7.2b),
 * pure. The server held it against what there is to choose; the page may have
 * been open longer, so it is held once more against the lists the dialog shows.
 * What is not in them is left out and named.
 */
import type { IntakeSuggestion, SuggestionShown } from './types';

/** The lists the dialog's pickers offer. */
export interface DialogChoices {
    projects: ReadonlyArray<{ id: string; teamId: string; archived?: boolean }>;
    types: ReadonlyArray<{ id: string }>;
    labels: ReadonlyArray<{ id: string; teamId: string | null }>;
}

export function shownInDialog(suggestion: IntakeSuggestion, requestProjectId: string, { projects, types, labels }: DialogChoices): { shown: SuggestionShown; gone: IntakeSuggestion['gone'] } {
    const gone = new Set(suggestion.gone);
    const listed = (field: 'project' | 'type', id: string | undefined, there: boolean): string | null => {
        if (id === undefined) return null;
        if (!there) gone.add(field);
        return there ? id : null;
    };
    const projectId = listed('project', suggestion.project?.id, projects.some((p) => p.id === suggestion.project?.id && !p.archived));
    const typeId = listed('type', suggestion.type?.id, types.some((t) => t.id === suggestion.type?.id));
    const teamId = projects.find((p) => p.id === (projectId ?? requestProjectId))?.teamId;
    const labelIds = suggestion.labels.map((l) => l.id).filter((id) => labels.some((l) => l.id === id && (l.teamId === null || l.teamId === teamId)));
    if (labelIds.length < suggestion.labels.length) gone.add('labels');
    return {
        shown: { projectId, typeId, labelIds, priority: suggestion.priority?.value ?? null },
        gone: [...gone],
    };
}

/** Whether there is anything to fill the dialog with. */
export const suggestsSomething = (s: IntakeSuggestion): boolean => s.project !== null || s.type !== null || s.labels.length > 0 || s.priority !== null;
