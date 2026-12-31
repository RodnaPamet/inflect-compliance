/**
 * Whether a page of the module offers a button that asks an AI model (Islestone
 * module 7.2b). For any of the module's questions: the door says whether this
 * person could ask it now (`moduleQuestionRefusal`: settings and counters, no
 * fact and no model), and this says what the page makes of a refusal.
 *
 * A button that can never work is not shown. One that only waits is: a stop is
 * lifted, and a day's number and a month's amount start again, and a button that
 * comes and goes is looked for. Whoever can switch the feature on is told that it is
 * off, because nobody else on the page can tell them.
 */
import type { RequestContext } from '@/app-layer/types';
import { moduleQuestionRefusal } from '@/app-layer/usecases/module-answers';
import { holdsDottedKey } from '@/lib/modules/dotted-key';
import type { ModuleQuestion } from '@/lib/modules/question-types';
import type { QuestionOffer } from '@/lib/pm/question-offer';

/** What passes by itself, or once an administrator allows it again. The page says it when the button is pressed. */
const PASSES: ReadonlySet<string> = new Set([
    'AI_STOPPED',
    'AI_QUESTION_PAUSED',
    'AI_MONTH_USED_UP',
    'AI_DAILY_LIMIT_REACHED',
    'AI_TOO_MANY_REQUESTS',
    // The setting or the plan could not be read just now.
    'AI_AVAILABILITY_UNCONFIRMED',
    'AI_PLAN_UNVERIFIED',
]);

/** What the workspace decides, by the key that changes it on Admin → AI features. */
const SWITCHES = { AI_TURNED_OFF_FOR_WORKSPACE: 'admin.tenant_lifecycle', LOCAL_ONLY_RESIDENCY: 'admin.manage' } as const;

export async function questionOffer<Input>(ctx: RequestContext, question: ModuleQuestion<Input>): Promise<QuestionOffer> {
    const refusal = await moduleQuestionRefusal(ctx, question);
    if (refusal === null || PASSES.has(refusal)) return { ask: true };
    if (refusal in SWITCHES) {
        const switchedOff = refusal as keyof typeof SWITCHES;
        if (holdsDottedKey(ctx.appPermissions, SWITCHES[switchedOff])) return { ask: false, switchedOff };
    }
    return null;
}
