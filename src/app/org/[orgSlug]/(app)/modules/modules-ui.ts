/**
 * The organization's modules page (Inflect Business P12.3a): the badge each
 * plan status, module access and commercial phase reads as, the command id a
 * trial is started with, the seats still free of a module (P12.3a2), and the
 * way to Stripe's pages.
 *
 * Every map is keyed by the server's own union, so a status, an access level
 * or a phase the server gains fails `tsc` here until it is given a badge.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import { apiErrorMessage } from '@/lib/api-error';
import type {
    CommercialAccess,
    CommercialPhase,
    ModuleSubscriptionStatusId,
} from '@/lib/billing/module-plans';
import type { OrgModuleSeatSummary } from '@/app-layer/usecases/module-seats';

export const SUBSCRIPTION_STATUS_BADGE: Readonly<Record<ModuleSubscriptionStatusId, StatusBadgeVariant>> = {
    TRIALING: 'info',
    ACTIVE: 'success',
    PAST_DUE: 'warning',
    SUSPENDED: 'error',
    ENDED: 'neutral',
};

export const ACCESS_BADGE: Readonly<Record<CommercialAccess, StatusBadgeVariant>> = {
    FULL: 'success',
    READ_ONLY: 'warning',
    NONE: 'neutral',
};

/** How each commercial phase reads beside a module's access. */
export const PHASE_BADGE: Readonly<Record<CommercialPhase, StatusBadgeVariant>> = {
    NOT_GOVERNED: 'neutral',
    SELF_HOSTED_DEFAULT: 'success',
    NO_SUBSCRIPTION: 'neutral',
    TRIAL: 'info',
    TRIAL_GRACE: 'warning',
    ACTIVE: 'success',
    PAST_DUE_GRACE: 'warning',
    LAPSED: 'warning',
    SUSPENDED: 'error',
    ENDED_EXIT_WINDOW: 'warning',
    ENDED: 'neutral',
    UNKNOWN: 'error',
};

/**
 * A fresh command id for one opening of the trial dialog. It is kept while
 * the dialog stays open, so a retry after a lost answer replays the first
 * trial instead of asking for another. The route accepts letters, digits,
 * `-` and `_`, up to 100 characters.
 */
export function newTrialCommandId(): string {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return `module-trial-${c.randomUUID()}`;
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return `module-trial-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The seats still free of one module, as the last write left them: `null`
 * when its plans do not count seats (unlimited), else never below zero.
 */
export function seatsLeft(summary: Pick<OrgModuleSeatSummary, 'seats' | 'claimed' | 'reserved'>): number | null {
    if (summary.seats === null) return null;
    return Math.max(0, summary.seats - summary.claimed - summary.reserved);
}

/**
 * Asks the server for one of Stripe's pages and goes there; `null` then, and
 * the page is left. Otherwise the sentence to show: the server's own for a
 * refusal, `failed` where it gave none.
 */
export async function goToStripe(route: string, body: object | undefined, failed: string): Promise<string | null> {
    try {
        const res = await fetch(route, {
            method: 'POST',
            ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
        });
        const answer = (await res.json().catch(() => null)) as { url?: unknown } | null;
        if (!res.ok) return res.status >= 500 ? failed : apiErrorMessage(answer, failed);
        if (typeof answer?.url !== 'string') return failed;
        window.location.assign(answer.url);
        return null;
    } catch {
        return failed;
    }
}
