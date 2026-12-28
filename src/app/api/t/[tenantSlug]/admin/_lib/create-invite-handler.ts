/**
 * Shared body of the tenant invite-creation routes.
 *
 * `POST /admin/members` (the members page's "Invite Member" form) and
 * `POST /admin/invites` both mint a TenantInvite. They used to be two
 * implementations, and they drifted: only the invites route emailed the
 * acceptance link and charged the per-tenant invite budget, while the
 * members route — the one the page calls — did neither, so the page
 * announced an email nobody sent. Two URLs, one implementation now.
 *
 * Each route keeps its own `requirePermission('admin.members', …)` and its
 * own Zod schema, because the permission and role-enum guardrails read
 * both in the route file. The route hands its parse to this handler, which
 * runs it AFTER the rate limit — the order the invites route always had.
 *
 * The leading underscore in `_lib` keeps Next.js from treating this
 * directory as a routable segment.
 */
import { NextRequest, NextResponse } from 'next/server';
import type { Role } from '@prisma/client';
import { createInviteToken } from '@/app-layer/usecases/tenant-invites';
import type { RequestContext } from '@/app-layer/types';
import { TENANT_INVITE_CREATE_LIMIT } from '@/lib/security/rate-limit';
import { enforceRateLimit, getClientIp, isRateLimitBypassed } from '@/lib/security/rate-limit-middleware';
import { jsonResponse } from '@/lib/api-response';
import { publicBaseUrl } from '@/lib/http/public-base-url';
import { sendInviteEmail } from '@/lib/email/invite-email';
import { LOCALE_COOKIE, resolveLocale, type Locale } from '@/lib/locale-constants';

/** The inviter's language: the `inflect_locale` cookie of the request that invited. */
export function inviterLocale(req: NextRequest): Locale {
    return resolveLocale(req.cookies.get(LOCALE_COOKIE)?.value);
}

type CreateInviteInput = Parameters<typeof createInviteToken>[1];

const TENANT_ROLE_LABEL: Record<string, string> = {
    OWNER: 'Owner',
    ADMIN: 'Admin',
    EDITOR: 'Editor',
    AUDITOR: 'Auditor',
    READER: 'Reader',
    EXTERNAL_AUDITOR: 'External auditor',
    CLIENT: 'Client',
};

/**
 * Charge the per-tenant invite budget: 20/hr per (tenantId, IP). Keyed on
 * tenant so a multi-IP attacker with one compromised ADMIN session still
 * burns the shared tenant budget — and shared by every invite route
 * (members, invites, External auditors), since each sends an email.
 *
 * @returns the 429 response to answer with, or null when within budget.
 */
export function chargeInviteBudget(req: NextRequest, ctx: RequestContext): NextResponse | null {
    if (isRateLimitBypassed()) return null;
    const enforcement = enforceRateLimit(req, {
        scope: `invite-create:${ctx.tenantId}`,
        config: TENANT_INVITE_CREATE_LIMIT,
        ip: getClientIp(req),
        userId: ctx.userId,
    });
    return enforcement.response ?? null;
}

/**
 * Email an invite's acceptance link. Best-effort: the invite is already
 * committed, so a mailer failure never fails creation — `url` is the
 * copy-paste fallback and the result tells the admin whether it went out.
 */
export async function emailInviteLink(
    req: NextRequest,
    ctx: RequestContext,
    invite: { email: string; expiresAt: Date },
    url: string,
    role: Role,
    /** The inviter's language, when the invitation is written in it (a Client's, 2c). */
    locale?: Locale,
): Promise<boolean> {
    const { sent } = await sendInviteEmail({
        to: invite.email,
        // The link leaves this request in an email from our own sender,
        // so its host is the configured one, never X-Forwarded-Host
        // (#5316): a caller who reaches the app without the proxy
        // controls that header.
        acceptUrl: publicBaseUrl(req) + url,
        kind: 'workspace',
        spaceName: ctx.tenantSlug ?? 'your workspace',
        roleLabel: TENANT_ROLE_LABEL[role] ?? role,
        // Written in the workspace's default language (#5996), unless the
        // caller names the inviter's.
        role,
        locale,
        tenantId: ctx.tenantId,
        expiresAt: invite.expiresAt,
    });
    return sent;
}

/**
 * Create the invite, email the acceptance link, and answer
 * `201 { invite, url, emailSent }`.
 *
 * `emailSent` is true only when a configured transport accepted the
 * message. It is false on a mailer failure AND when no mailer is
 * configured (a self-hosted deployment without SMTP), so the caller can
 * tell the admin to share `url` themselves.
 */
export async function createInvitePostHandler(
    req: NextRequest,
    ctx: RequestContext,
    parse: (body: unknown) => CreateInviteInput,
): Promise<NextResponse> {
    const limited = chargeInviteBudget(req, ctx);
    if (limited) return limited;

    const input = parse(await req.json());
    const result = await createInviteToken(ctx, input);
    const sent = await emailInviteLink(req, ctx, result.invite, result.url, input.role);

    return jsonResponse(
        { invite: result.invite, url: result.url, emailSent: sent },
        { status: 201 },
    );
}
