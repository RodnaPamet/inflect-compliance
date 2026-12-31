/**
 * What the assistant stream emits, and why each event exists (#3809).
 *
 * ═══ A SILENT PAUSE READS AS A HANG ═══
 *
 * The event set is not a convenience for the UI; each member exists because
 * without it some real state is indistinguishable from a stalled connection:
 *
 *   · `thinking` — the model has the question and no tool result yet;
 *   · `tool_call` — a named lookup is in flight, which is what justifies the
 *     wait to the person watching. A bare spinner does not;
 *   · `tool_result` — the lookup returned, and whether it was TRUNCATED;
 *   · `answer` — the text, in one or more chunks;
 *   · `records` — what the sheet may link in that text, and draw below it;
 *   · `notRead` — what that text says and nothing the turn read holds;
 *   · `attachments` — the charts and files the answer came with;
 *   · `remembered` — something the person said was kept, for them to see and undo;
 *   · `saved` — which saved chat the turn is in, or that saving it failed;
 *   · `refusal` — a guard said no, WITH its reason. An empty stream that ends
 *     is indistinguishable from a crash, so the user retries, which spends
 *     again and teaches them the feature is unreliable;
 *   · `halt` — a bound was reached. The answer so far is real but incomplete,
 *     and saying so is the whole point of the bounds;
 *   · `done` — the turn is over. Without it a client cannot tell "finished"
 *     from "connection still open, nothing more coming yet".
 *
 * `error` is deliberately NOT in that list. Every terminal state a user should
 * see is either `refusal`, `halt` or `done`; an `error` event would be a fourth
 * way to end that carries no actionable reason, and the thing it would be used
 * for — the provider being unavailable — is already a `halt` outcome that says
 * the data was not read and nothing was created.
 */
import type { GrantedModuleId } from '@/lib/modules/gate';

import type { AnswerAttachment } from './attachment-types';
import type { AnswerRecords } from './records';
import type { AssistantSentence } from './sentences';
import type { LoopOutcome } from './tool-loop';

/** One proposal a turn made, by the id array the funnel put it in. */
export interface AnswerProposal {
    readonly id: string;
    readonly kind: string;
    /** `PENDING`, or `QUARANTINED` for one the content guard withheld, which nobody will review. */
    readonly status: string;
    /** For a module's proposal: the module, whose own card shows it to the person who asked. */
    readonly module?: GrantedModuleId;
}

export type AssistantStreamEvent =
    | { readonly type: 'thinking' }
    | { readonly type: 'tool_call'; readonly name: string }
    | { readonly type: 'tool_result'; readonly name: string; readonly ok: boolean; readonly truncated: boolean }
    | {
          readonly type: 'answer';
          readonly text: string;
          /**
           * The server's seal on `text` (#5054), sent back with the answer as
           * history so the server's own words are not re-scanned as the
           * person's. Grants nothing. See `answer-seal.ts`.
           */
          readonly seal?: string;
          /** Present when the server composed `text`: what the sheet words it from, in its own language. */
          readonly sentence?: AssistantSentence;
          /** The held modules' pages `text` names, for the sheet to link. */
          readonly pages?: readonly string[];
          /**
           * Present only when the turn QUEUED or QUARANTINED a proposal.
           *
           * `status` is carried rather than a boolean `queued`, because the
           * set of statuses belongs to the proposal record and a boolean here
           * would have to be re-derived — and the derivation that matters
           * ("is this queued?") is exactly the one a UI must not get wrong.
           */
          readonly proposal?: {
              readonly id: string;
              readonly kind: string;
              readonly status: string;
          };
          /**
           * Every proposal of the turn (Islestone module 6.4c). `proposal`
           * above stays for a page from before it, and names the first alone;
           * a page that knows this one reads nothing else.
           */
          readonly proposals?: readonly AnswerProposal[];
      }
    /**
     * After the `answer` it is about, and only when there is something to link
     * (Islestone module 6.4b): keys, ids and a filtered page, never a title.
     */
    | { readonly type: 'records'; readonly records: readonly AnswerRecords[] }
    /** After the `answer` it is about, and only when there are any: the keys, dates and figures in it that stand in nothing the turn read (gate H7). */
    | { readonly type: 'notRead'; readonly said: readonly string[] }
    /** After the `answer` it came with, and only when the turn made a chart or a file. */
    | {
          readonly type: 'attachments';
          readonly attachments: readonly AnswerAttachment[];
          /** Of a saved turn only: how many were too large to keep. */
          readonly leftOut?: number;
      }
    /** As it happens, and before the answer: it is kept whatever becomes of the answer. */
    | { readonly type: 'remembered'; readonly id: string; readonly text: string }
    /** Where this person's chats are saved: the chat this turn is in, or `null` when it could not be saved, and the days it is kept. */
    | { readonly type: 'saved'; readonly chatId: string | null; readonly keepDays: number }
    | { readonly type: 'refusal'; readonly reason: string; readonly sentence?: AssistantSentence }
    /** `limit` is the number `notice` names, where it names one, and `flagged` the keys of the records (#6809). */
    | { readonly type: 'halt'; readonly outcome: LoopOutcome; readonly notice: string; readonly limit?: number; readonly flagged?: readonly string[] }
    | { readonly type: 'done'; readonly truncatedAny: boolean };

/**
 * SSE wire format, matching `notifications/stream/route.ts`.
 *
 * `data: <json>\n\n` with no `event:` field — the client switches on the
 * payload's own `type`, so adding an event later does not require the client to
 * subscribe to a new named channel it does not know about yet.
 */
export function sseData(event: AssistantStreamEvent): string {
    return `data: ${JSON.stringify(event)}\n\n`;
}

/** An SSE comment. Invisible to `EventSource` consumers, used for the heartbeat. */
export function sseComment(text: string): string {
    return `: ${text}\n\n`;
}
