'use client';

/**
 * Leaving for a calendar provider's page (Islestone module A18c; Islestone's
 * `components/calendar-sync/navigate.ts`, sub-phase 3.3b, same licensor): a
 * top-level navigation to the URL the server answered, so the CSP is unchanged
 * (no script, frame or fetch reaches a provider from the browser). Its own
 * module so a rendered test can observe it.
 */
export function leaveFor(url: string): void {
    window.location.assign(url);
}
