/**
 * The PM module's intake pages' paths (Islestone module A8; Islestone's
 * `src/lib/intake/paths.ts`, same licensor): under `/t/<slug>`, and the
 * public pages at the site root (A9b, decision 823). Client-safe.
 */

/** The workspace's Intake page, optionally opened on one request. */
export function intakePath(requestId?: string): string {
    return requestId ? `/pm/intake?request=${encodeURIComponent(requestId)}` : '/pm/intake';
}

/** A project's Intake page. */
export function projectIntakePath(keyPrefix: string): string {
    return `/pm/projects/${encodeURIComponent(keyPrefix)}/intake`;
}

/** The forms a member may send a request through. */
export function intakeFormsPath(): string {
    return '/pm/forms';
}

/** The page a member sends a request through one internal form on. */
export function intakeFormPath(formId: string): string {
    return `/pm/forms/${encodeURIComponent(formId)}`;
}

/**
 * A public form's page, at the site root, outside `/t/`: the link carries the
 * form's random public id and nothing about the workspace.
 */
export function publicIntakeFormPath(publicId: string): string {
    return `/pm-forms/${encodeURIComponent(publicId)}`;
}

/**
 * The page an outside requester confirms their address on, from the emailed
 * link. The link carries the email's language, because the page reads nothing
 * and so cannot ask which workspace the token belongs to.
 */
export function publicIntakeConfirmPath(token: string, locale: string): string {
    return `/pm-forms/confirm/${encodeURIComponent(token)}?lang=${encodeURIComponent(locale)}`;
}
