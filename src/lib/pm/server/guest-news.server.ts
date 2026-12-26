/**
 * Tell a guest what was opened to them, or changed (Islestone module 8.4g): the email the
 * routes of a project's guests send once the act has committed. An invitation is written
 * in the language of whoever invites, whom the person knows; the others in the
 * workspace's, as every email to somebody who is in it.
 */
import type { NextRequest } from 'next/server';

import type { RequestContext } from '@/app-layer/types';
import type { GuestNews } from '@/app-layer/usecases/pm/project-guests';
import { sendProjectGuestEmail } from '@/lib/email/project-guest-email';
import { publicBaseUrl } from '@/lib/http/public-base-url';
import { inviterLocale } from '@/lib/security/invite-budget';

export async function mailGuestNews(req: NextRequest, ctx: RequestContext, kind: 'INVITED' | 'ADDED' | 'LEVEL', news: GuestNews, invite?: { url: string; expiresAt: Date }): Promise<boolean> {
    const { sent } = await sendProjectGuestEmail({
        kind,
        to: news.to,
        tenantId: ctx.tenantId,
        projectName: news.projectName,
        level: news.level,
        by: news.by,
        // The configured host, never one a caller's header names (#5316).
        url: publicBaseUrl(req) + (invite?.url ?? `/t/${ctx.tenantSlug ?? ''}/pm/projects/${encodeURIComponent(news.keyPrefix)}`),
        ...(invite ? { expiresAt: invite.expiresAt, locale: inviterLocale(req) } : {}),
    });
    return sent;
}
