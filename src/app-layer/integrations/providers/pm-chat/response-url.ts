/**
 * The person's private answer to what they did in Slack (Islestone module A38c;
 * Islestone's `providers/chat/response-url.ts`, sub-phase 5.4a, same licensor):
 * "Link your account", or why nothing was done.
 *
 * The address is the payload's own, so it is held to Slack's one shape first
 * (`isTrustedSlackResponseUrl`) and goes through Platform's `safeFetch`, within
 * five seconds; its answer is not read. A failure is false, never thrown: the
 * act was refused already, and the words are all that is lost. Server-only.
 */
import { safeFetch } from '@/app-layer/automation/webhook-safety';
import { isTrustedSlackResponseUrl } from '@/lib/pm/chat/slack/response-url';

export async function answerInSlack(responseUrl: string | undefined, message: { text: string }): Promise<boolean> {
    if (!isTrustedSlackResponseUrl(responseUrl)) return false;
    try {
        const res = await safeFetch(responseUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ text: message.text, response_type: 'ephemeral', replace_original: false }),
            signal: AbortSignal.timeout(5_000),
        });
        await res.body?.cancel();
        return res.ok;
    } catch {
        return false;
    }
}
