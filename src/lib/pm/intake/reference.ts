/**
 * A request's short reference (Islestone module A8; Islestone's
 * `src/lib/intake/reference.ts`, same licensor): the last eight characters
 * of its id, upper-cased, shown on the confirmation so the sender can quote
 * it. It carries nothing about the workspace. Client-safe.
 */
export function intakeReference(requestId: string): string {
    return requestId.slice(-8).toUpperCase();
}
