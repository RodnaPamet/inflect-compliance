/**
 * Slack's deployment switch in the PM module (Islestone module A38b;
 * Islestone's `src/lib/chat/switch.ts`, sub-phase 5.4a, same licensor; its ADR
 * 0022).
 *
 *   PM_SLACK=1       open, with the deployment's Slack app configured
 *   anything else    closed, everywhere
 *
 * Islestone opens it outside production when unset; here nothing reaches Slack
 * unless a deployment says so. Closed, every Slack route, callback and receiver
 * is a 404 before anything is read, and no job does anything. Server-only.
 */
import { env } from '@/env';

/** Open, and the deployment's Slack app (its id, client pair and signing secret) is set. */
export function isPmSlackAvailable(): boolean {
    return env.PM_SLACK === '1' && Boolean(env.PM_SLACK_APP_ID && env.PM_SLACK_CLIENT_ID && env.PM_SLACK_CLIENT_SECRET && env.PM_SLACK_SIGNING_SECRET);
}
