/**
 * Which host a workspace's email links point at (Infleqt Audit 5a, owner
 * decision 183): every email about an audit firm's workspace links to the
 * audit domain, every other email to the deployment's `APP_URL`.
 *
 * Server only (reads `@/env`). The email templates keep building their links
 * with `appLink`, against `APP_URL`, because a template knows a workspace's
 * slug and not its edition. The SEND decides: `processOutbox`, the compliance
 * digest and the invitation email know the workspace, read its edition, and
 * move every link from `APP_URL` to the audit origin with `rebaseAppLinks`.
 *
 * Only the deployment's own origin is moved, and only where it is followed by
 * a `/`, so a link to another site (a vendor's page, Microsoft's consent page)
 * and a host that merely starts with the same letters are never touched. The
 * audit origin is the FIRST host on the configured list (`AUDIT_EDITION_HOSTS`),
 * never a request's host: an email is not an answer to a request.
 */
import { env } from '@/env';
import type { ProductEdition } from './edition';
import { auditEditionHosts } from './request-brand';

/** `APP_URL` without trailing slashes; empty when unset. */
export function appUrlOrigin(): string {
    return (env.APP_URL ?? '').trim().replace(/\/+$/, '');
}

/** `https://<the first configured audit host>`. */
export function auditEditionOrigin(): string {
    return `https://${auditEditionHosts()[0]}`;
}

/** The origin a workspace's email links point at. */
export function workspaceEmailOrigin(edition: ProductEdition): string {
    return edition === 'AUDIT' ? auditEditionOrigin() : appUrlOrigin();
}

/**
 * `body` with every link into the deployment (`APP_URL` followed by `/`)
 * moved to the workspace's email origin. A non-audit workspace's body, and
 * any body when `APP_URL` is unset (its links are relative and name no host
 * to move), comes back unchanged.
 */
export function rebaseAppLinks(body: string, edition: ProductEdition): string {
    if (edition !== 'AUDIT') return body;
    const from = appUrlOrigin();
    if (!from) return body;
    const to = auditEditionOrigin();
    if (from === to) return body;
    return body.split(`${from}/`).join(`${to}/`);
}
