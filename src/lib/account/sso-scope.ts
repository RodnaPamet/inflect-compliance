/**
 * What a session may do to the ACCOUNT, as opposed to a workspace.
 *
 * A session opened through a workspace's single sign-on is vouched for by that
 * workspace's identity provider, and the provider is configured by that
 * workspace's administrator: it vouches for the person in that workspace and
 * nowhere else (`src/lib/auth/sso-session.ts`). The workspace gates already
 * refuse every other workspace to such a session. The account routes are not
 * workspace-scoped, so they ask here:
 *
 *   - An account-wide write (display name, avatar, password) is seen in every
 *     workspace and organisation the account belongs to. An SSO-scoped session
 *     may make it only while the account belongs to no other workspace and no
 *     organisation, so nothing outside its own workspace sees the change.
 *   - A session held at its primary workspace's MFA challenge makes none,
 *     whatever opened it: the edge holds these paths, and so do the routes.
 *   - An SSO-scoped session reaches no organization, so it neither lists nor
 *     creates one, and it joins nothing through an invitation: what it joined
 *     would be outside the workspace that opened it.
 *   - Reading a colleague's avatar is scoped to the session's own workspace,
 *     and a workspace the Entra gate refused this session counts for nothing.
 */
import type { NextRequest } from 'next/server';
import prisma from '@/lib/prisma';
import { forbidden } from '@/lib/errors/types';
import {
    WORKSPACE_MFA_REQUIRED,
    assertOrganizationMfaSatisfied,
    type OrganizationMfaClaims,
} from '@/lib/auth/workspace-mfa';
import type { InviteRefusal } from '@/lib/invite-refusals';

export interface AccountSessionScope {
    userId: string;
    ssoTenantId?: string | null;
    entraGateDeniedTenantIds?: readonly string[] | null;
}

export const SSO_SCOPED_ACCOUNT_WRITE_REFUSAL =
    'This change applies to your account in every workspace. Sign in with your password or a Google or Microsoft account to make it, because this session was opened by one workspace’s single sign-on.';

/**
 * Refuse an account-wide write from a session still held at its MFA challenge,
 * and from an SSO-scoped one that reaches beyond its workspace. `mfaPending` is
 * required so no caller can forget it.
 */
export async function assertAccountWideWriteInScope(
    scope: AccountSessionScope & { mfaPending: boolean | null | undefined },
): Promise<void> {
    if (scope.mfaPending === true) throw forbidden(WORKSPACE_MFA_REQUIRED);
    if (scope.ssoTenantId == null) return;
    const [otherWorkspaces, organisations] = await Promise.all([
        prisma.tenantMembership.count({
            where: { userId: scope.userId, tenantId: { not: scope.ssoTenantId } },
        }),
        prisma.orgMembership.count({ where: { userId: scope.userId } }),
    ]);
    if (otherWorkspaces > 0 || organisations > 0) {
        throw forbidden(SSO_SCOPED_ACCOUNT_WRITE_REFUSAL);
    }
}

/**
 * Refuse the organization list and creation to a session that may reach no
 * organization: an SSO-scoped one, and one that still owes a workspace its MFA
 * code, past a cut-short membership claim too. `getOrgCtx` asks the same two for
 * a named organization.
 */
export async function assertMayUseOrganizations(
    session: OrganizationMfaClaims & { userId: string; membershipTenantIds?: readonly string[] },
    req: NextRequest,
): Promise<void> {
    if (session.ssoTenantId != null) {
        throw forbidden(
            'This session was opened by one workspace’s single sign-on, so it reaches no organization. Sign in with your password or a Google or Microsoft account.',
        );
    }
    await assertOrganizationMfaSatisfied(session.userId, session, req);
}

/**
 * Refuse an SSO-scoped session an invitation. Asked before the invitation is
 * claimed, so it stays open for the person to accept from their own sign-in.
 */
export function assertMayAcceptInvitation(ssoTenantId: string | null | undefined): void {
    if (ssoTenantId == null) return;
    throw forbidden(
        'This session was opened by one workspace’s single sign-on, so it cannot accept an invitation. Sign out, sign in with your password or a Google or Microsoft account, and open the invitation again.',
        { reason: 'INVITE_SSO_SESSION' satisfies InviteRefusal },
    );
}
