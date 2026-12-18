/**
 * The shape of an evidence request's tags (Infleqt Audit 4Uh; owner decisions
 * 128-131). Pure, so the server, the request page and the list agree on what
 * one tag is.
 *
 * A tag is what a person typed, with its spaces trimmed and runs of spaces
 * made one. Its key is that label in lower case: two labels with one key are
 * one tag, on a request (unique key) and across the workspace (the label the
 * workspace already uses wins).
 */

/** The longest tag label, in characters. */
export const REQUEST_TAG_MAX_CHARS = 40;
/** At most this many tags on one request. */
export const REQUEST_TAG_CAP = 10;

export interface RequestTagView {
    id: string;
    label: string;
    key: string;
}

/** A workspace tag offered for picking and filtering, with how many requests carry it. */
export interface WorkspaceTag {
    key: string;
    label: string;
    count: number;
}

/** The label of what was typed: trimmed, inner spaces made one; '' when nothing is left. */
export function tagLabelOf(raw: string): string {
    return raw.replace(/\s+/g, ' ').trim();
}

/** The key of a label: one tag whatever its case. */
export function tagKeyOf(label: string): string {
    return tagLabelOf(label).toLowerCase();
}

/** Whether a set of tags holds this label already, by key. */
export function hasTag(tags: ReadonlyArray<{ key: string }>, label: string): boolean {
    const key = tagKeyOf(label);
    return tags.some((t) => t.key === key);
}
