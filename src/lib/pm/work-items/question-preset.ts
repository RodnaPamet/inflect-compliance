/**
 * The Question preset (Islestone module A10c; Islestone's
 * `src/lib/work-items/question-preset.ts`, same licensor, its owner decisions
 * 116 and 118). Nothing is seeded: settings → Work item types offers "Add the
 * Question type" (`addQuestionType`, one transaction), and a project's item
 * templates offer "Add a Question template", saved through the ordinary
 * template route. "Question" is the workspace's data, like the seeded
 * Feature; nothing in code depends on a type's name or identity: a
 * question-like type is any type whose field set shows the answer.
 *
 * Client-safe: the server and the forms read these same values.
 */
import { requirementOf, resolveFieldSet, type BuiltInField, type FieldRequirementValue, type FieldSetEntry } from './field-sets';

export const QUESTION_TYPE_PRESET: { name: string; fields: ReadonlyArray<{ field: BuiltInField; requirement: FieldRequirementValue }> } = {
    name: 'Question',
    fields: [
        { field: 'dueDate', requirement: 'REQUIRED' },
        { field: 'waitingOn', requirement: 'REQUIRED' },
        { field: 'answer', requirement: 'OPTIONAL' },
    ],
};

/** Days from today a Question template's items are due. */
export const QUESTION_TEMPLATE_DUE_IN_DAYS = 5;

/** Does `typeId`'s field set (its workspace-wide built-in rules) show the answer? */
export function typeShowsAnswer(entries: readonly FieldSetEntry[], typeId: string): boolean {
    return requirementOf(resolveFieldSet(entries, typeId), 'answer') !== 'HIDDEN';
}
