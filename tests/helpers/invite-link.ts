/**
 * The token in an invitation's link (`/invite/<token>`, `/invite/org/<token>`).
 * The link is the only place it exists: the database holds its hash.
 */
export function inviteTokenOf(url: string): string {
    const token = url.slice(url.lastIndexOf('/') + 1);
    if (!token) throw new Error(`no token in ${url}`);
    return token;
}
