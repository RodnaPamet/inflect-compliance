/**
 * What an Infleqt Audit address (`audit.infleqt.io`) does with a workspace or
 * an organization that is not an audit firm's (owner decision 2026-12-29): it
 * opens in the main product instead, on that product's own address.
 *
 * WHERE THE PERSON SEES IT, NOT WHAT THEY MAY REACH. The two addresses are one
 * app and one database, and a session belongs to one address, so a workspace
 * sent to the main product is signed in to there. What a person may reach is
 * decided as before, by their membership and the organization's edition: the API
 * answers the same on every address, and an audit firm still opens on the main
 * one.
 *
 * The address a person is sent to is the deployment's own `APP_URL`, never one
 * read from the request. A deployment with no `APP_URL`, or whose `APP_URL` is
 * itself an audit address, has no other product to send anybody to, and every
 * function here then leaves the page as it is.
 */
import { env } from '@/env';
import type { SignInDestinations } from '@/lib/auth/sign-in-destinations';
import { hostIsAuditEdition } from './brand';
import { auditEditionHosts, brandForRequest } from './request-brand';

export interface HeaderReader {
    get(name: string): string | null;
}

/** The main product's origin for a request on an audit address; `null` for every other request. */
export function mainProductOrigin(headers: HeaderReader): string | null {
    if (brandForRequest(headers).edition !== 'AUDIT' || !env.APP_URL) return null;
    const main = new URL(env.APP_URL);
    return hostIsAuditEdition(main.hostname, auditEditionHosts()) ? null : main.origin;
}

/** The destinations an audit address offers: audit firms and their clients. */
export function auditDestinations(d: SignInDestinations): SignInDestinations {
    return {
        ...d,
        workspaces: d.workspaces.filter((w) => w.edition === 'AUDIT'),
        organizations: d.organizations.filter((o) => o.edition === 'AUDIT'),
    };
}
