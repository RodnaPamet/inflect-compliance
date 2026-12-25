/**
 * The limits of a PM item template (Islestone module A7c1) and a project
 * template (A7c2) (Islestone's `TEMPLATE_LIMITS`, same licensor), and a
 * project template's summary. Client-safe: the forms read them, and the
 * request schemas and the usecases hold them.
 */
export const TEMPLATE_LIMITS = {
    nameLength: 100,
    titleLength: 500,
    descriptionLength: 50_000,
    subItems: 50,
    dueInDaysMax: 3650,
    /** A project template's content (A7c2). */
    fields: 50,
    options: 200,
    milestones: 50,
    itemTemplates: 50,
    items: 200,
    /** A project's checklists a template carries (A33a; Islestone's rule 13). */
    checklists: 20,
    contentBytes: 256 * 1024,
} as const;

/** The content version a save writes (A7c2): descriptions are item-text documents, or plain strings read by their lines. */
export const PROJECT_TEMPLATE_CONTENT_VERSION = 1;

/** A project template as `GET /pm/project-templates` lists it; the counts only for a viewer who manages templates. */
export interface ProjectTemplateSummary {
    id: string;
    name: string;
    archived: boolean;
    createdAt: string;
    counts?: { customFields: number; milestones: number; itemTemplates: number; items: number; checklists: number };
}
