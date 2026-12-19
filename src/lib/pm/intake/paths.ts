/**
 * The PM module's intake pages' paths, under `/t/<slug>` (Islestone module
 * A8; Islestone's `src/lib/intake/paths.ts`, same licensor, without the
 * public form's path, which comes with A9). Client-safe.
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
