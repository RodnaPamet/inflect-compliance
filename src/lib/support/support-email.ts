/**
 * The two places the deployment names for somebody who is stuck. Server-only; a page reads
 * them through `useSupport`.
 *
 * Read from `process.env` for the reason `deploymentSenderAddress` is (`sender-identity.ts`):
 * the emails that carry the address are built in bundled chunks. Their form is held in
 * `src/env.ts`.
 */

/**
 * The address people write to for support (`SUPPORT_EMAIL`, owner decision 867), or
 * undefined: with none named by the deployment, no page and no email offers one. One
 * address for every product and every workspace of the deployment (decision 855).
 */
export function supportEmail(): string | undefined {
    return process.env.SUPPORT_EMAIL?.trim() || undefined;
}

/**
 * The page that says whether the product is up (`STATUS_PAGE_URL`, owner decision 870), or
 * undefined where the deployment names none. It is hosted elsewhere, so that it answers when
 * this server does not.
 */
export function statusPageUrl(): string | undefined {
    return process.env.STATUS_PAGE_URL?.trim() || undefined;
}
