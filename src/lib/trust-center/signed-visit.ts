/**
 * Label a signed agent's visit to a public trust-center surface, after the
 * answer has gone (web-bot-auth 3.1 and 3.3).
 *
 * ── It cannot delay, change or break the answer ──
 *
 * `noteSignedVisit` returns nothing, so no caller can branch on a verdict: a
 * signature is a label and never authorization (D-L1-7). The checks that need
 * no key run at once, in microseconds and with no I/O. Reading a stranger's
 * key directory can take seconds, so that and the count run in `after()`, when
 * the response has been sent. Nothing here throws.
 *
 * A request with no Web Bot Auth signature, which is nearly every request,
 * schedules nothing at all.
 *
 * ── What is kept ──
 *
 * One more visit for the operator, for a VERIFIED signature only. Every other
 * outcome is a metric with a code for a reason. No header, address or path is
 * logged: the download path carries its token.
 */
import { after, type NextRequest } from 'next/server';

import { env } from '@/env';
import { recordInboundSignature, type SignedSurface } from '@/lib/observability/integration-metrics';
import { logger } from '@/lib/observability/logger';
import { directoryAuthorityFrom } from '@/lib/web-bot-auth/directory';
import { keyDirectories, type KeyDirectories } from '@/lib/web-bot-auth/directory-reader';
import {
    prepareSignedRequest,
    settleSignedRequest,
    type IncomingRequest,
    type SignedRequestCandidate,
    type SignedRequestVerdict,
} from '@/lib/web-bot-auth/verify';

import { countAgentVisit, type VisitedTrustCenter } from './agent-visits';

export interface SignedVisit {
    readonly surface: SignedSurface;
    readonly center: VisitedTrustCenter;
    /** Test seam: the process's shared, bounded cache everywhere else. */
    readonly directories?: KeyDirectories;
}

export function noteSignedVisit(request: IncomingRequest, visit: SignedVisit): void {
    try {
        // Without an https APP_URL there is no authority to judge against, and
        // the request's own Host is never one.
        const authority = directoryAuthorityFrom(env.APP_URL);
        if (!authority) return;
        const prepared = prepareSignedRequest(request, { authority, now: Math.floor(Date.now() / 1000) });
        if (prepared.outcome === 'unsigned') return;
        if (prepared.outcome === 'candidate') after(() => settleAndCount(prepared, visit));
        else record(visit.surface, prepared);
    } catch (error) {
        giveUp(visit.surface, error);
    }
}

/** The same for a route handler, which holds the request itself. */
export function noteSignedApiVisit(req: NextRequest, visit: SignedVisit): void {
    noteSignedVisit(
        {
            method: req.method,
            path: req.nextUrl.pathname,
            search: req.nextUrl.search,
            header: (name) => req.headers.get(name),
        },
        visit,
    );
}

async function settleAndCount(candidate: SignedRequestCandidate, visit: SignedVisit): Promise<void> {
    try {
        const verdict = await settleSignedRequest(candidate, visit.directories ?? keyDirectories);
        record(visit.surface, verdict);
        if (verdict.outcome === 'verified') await countAgentVisit(visit.center, verdict.agent.directoryOrigin);
    } catch (error) {
        giveUp(visit.surface, error);
    }
}

function record(surface: SignedSurface, verdict: SignedRequestVerdict): void {
    if (verdict.outcome === 'unsigned') return;
    recordInboundSignature({
        surface,
        outcome: verdict.outcome,
        reason: verdict.outcome === 'verified' ? 'none' : verdict.reason,
    });
}

/** The visitor has their answer whatever happened here; an operator should still hear of it. */
function giveUp(surface: SignedSurface, error: unknown): void {
    logger.warn('signed agent visit was not counted', {
        component: 'trust-center',
        surface,
        error: error instanceof Error ? error.name : 'unknown',
    });
}
