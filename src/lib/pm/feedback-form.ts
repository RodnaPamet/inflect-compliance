/**
 * The form "Send feedback" opens (Islestone module 9.1), or undefined: with none named by
 * the deployment there is no button anywhere. Which form it is, the owner's own or another,
 * is the deployment's choice alone and no workspace's. Server-only.
 */
import { env } from '@/env';

export function feedbackFormUrl(): string | undefined {
    return env.PM_FEEDBACK_FORM_URL;
}
