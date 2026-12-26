/**
 * The hourly budget of invitations, and the language one is written in: what every route
 * that emails an invitation asks (`admin/_lib/create-invite-handler.ts`, and since the
 * Islestone module's 8.4g the invitation of a project's guest).
 */
import type { NextRequest, NextResponse } from 'next/server';

import { LOCALE_COOKIE, resolveLocale, type Locale } from '@/lib/locale-constants';
import { TENANT_INVITE_CREATE_LIMIT } from '@/lib/security/rate-limit';
import { enforceRateLimit, getClientIp, isRateLimitBypassed } from '@/lib/security/rate-limit-middleware';

/** The inviter's language: the `inflect_locale` cookie of the request that invited. */
export function inviterLocale(req: NextRequest): Locale {
    return resolveLocale(req.cookies.get(LOCALE_COOKIE)?.value);
}

/**
 * Charge the per-tenant invite budget: 20/hr per (tenantId, IP). Keyed on
 * tenant so a multi-IP attacker with one compromised ADMIN session still
 * burns the shared tenant budget — and shared by every invite route
 * (members, invites, External auditors, a project's guests), since each sends an email.
 *
 * @returns the 429 response to answer with, or null when within budget.
 */
export function chargeInviteBudget(req: NextRequest, ctx: { tenantId: string; userId: string }): NextResponse | null {
    if (isRateLimitBypassed()) return null;
    const enforcement = enforceRateLimit(req, {
        scope: `invite-create:${ctx.tenantId}`,
        config: TENANT_INVITE_CREATE_LIMIT,
        ip: getClientIp(req),
        userId: ctx.userId,
    });
    return enforcement.response ?? null;
}
