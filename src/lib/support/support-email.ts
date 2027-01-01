/**
 * The address people write to for support (`SUPPORT_EMAIL`, owner decision 867), or
 * undefined: with none named by the deployment, no page and no email offers one. One
 * address for every product and every workspace of the deployment (decision 855).
 *
 * Read from `process.env` for the reason `deploymentSenderAddress` is (`sender-identity.ts`):
 * the emails that carry it are built in bundled chunks. Its form is held in `src/env.ts`.
 * Server-only; a page reads it through `useSupportEmail`.
 */
export function supportEmail(): string | undefined {
    return process.env.SUPPORT_EMAIL?.trim() || undefined;
}
