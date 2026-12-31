'use client';

/**
 * The words around an answer, in the reader's language (Islestone module 6.4a).
 *
 * The model answers in the language it was asked in. What stands around the
 * answer is not the model's: the name of a tool, the outcome of a proposal, a
 * refusal, the notice of a turn that stopped early. The server sends those as
 * codes beside its English text (`sentences.ts`), and this words them. A name
 * or a code this build does not know, from a newer server, is shown as sent.
 */
import { useTranslations } from 'next-intl';

import type { AssistantSentence } from '@/app-layer/ai/assistant/sentences';
import type { LoopOutcome } from '@/app-layer/ai/assistant/tool-loop';
import { useMayOpenProposalQueue } from '@/components/agentic/use-proposal-queue-href';
import { proposalKindLabelKey } from '@/lib/agentic/proposal-labels';
import { MCP_OWN_RECORD_TOOL_NAMES, MCP_PROPOSE_TOOL_NAMES, MCP_READ_TOOL_NAMES, moduleOfMcpTool } from '@/lib/mcp/tool-catalogue';
import { MODULE_ASSISTANTS } from '@/lib/modules/assistant';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { useTenantContext } from '@/lib/tenant-context-provider';

import { plainAnswer } from './plain-answer';
import type { AssistantTurnState } from './use-assistant-stream';

/** The assistant's own are in no catalogue: `answer-attachments.ts`, `memory-tool.ts` and `chats-tool.ts` in `ai/assistant/` make them. */
const PRODUCT_TOOLS: readonly string[] = [...MCP_READ_TOOL_NAMES, ...MCP_PROPOSE_TOOL_NAMES, 'show_chart', 'offer_file', 'save_memory', 'search_my_chats'];

/**
 * Every way a turn stops early, with its text and whether that names a number:
 * one added to the loop without its words fails the type check.
 */
const HALTED: Readonly<Record<Exclude<LoopOutcome, 'answered'>, { text: string; numbered: boolean }>> = {
    'halted-iterations': { text: 'iterations', numbered: true },
    'halted-tool-calls': { text: 'toolCalls', numbered: true },
    'halted-wall-clock': { text: 'wallClock', numbered: true },
    'halted-output-limit': { text: 'outputLimit', numbered: false },
    'halted-provider-unavailable': { text: 'providerUnavailable', numbered: false },
    'halted-guard-review': { text: 'guardReview', numbered: false },
    'halted-agents-stopped': { text: 'agentsStopped', numbered: false },
};

/** Where the catalogue names a tool, or `null` for one it has no words for. */
function toolKey(name: string): string | null {
    if (PRODUCT_TOOLS.includes(name)) return `assistant.tools.${name}`;
    const from = moduleOfMcpTool(name);
    const texts = from && MODULE_ASSISTANTS[from]?.texts;
    // An agent's own record is no tool of a person's assistant.
    return texts && !MCP_OWN_RECORD_TOOL_NAMES.includes(name) ? `${texts}.tools.${name}` : null;
}

export interface AssistantWords {
    /** What a tool does, as a phrase of its own: "Looking up work items". Its raw name where it has none. */
    tool(name: string): string;
    /** The line while it runs. */
    calling(name: string): string;
    /** The link to a page an answer's figures are on, or `null` for a page this build has no words for. */
    view(module: GrantedModuleId, key: string): string | null;
    /** The answer as plain text, without the notice of a turn that stopped early, which `halt` says. */
    answer(state: AssistantTurnState): string;
    halt(state: AssistantTurnState): string;
    /** A refusal, or an error the server gave a reason for. */
    refusal(state: AssistantTurnState, text: string): string;
}

export function useAssistantWords(): AssistantWords {
    const t = useTranslations('assistant');
    // For the keys that a name or a code decides, some of them a module's.
    const tOf = useTranslations();
    type Key = Parameters<typeof tOf>[0];
    // A turn that fell over may have proposed something first, and its sentence
    // sends the person to look (6.4d). To the queue, if its page opens for them;
    // to an administrator, if not; nowhere, if they can propose nothing.
    const mayOpenQueue = useMayOpenProposalQueue();
    const { assistant } = useTenantContext();
    const queue = !assistant?.proposes ? 'none' : mayOpenQueue ? 'open' : 'ask';

    const say = (sentence: AssistantSentence | null, text: string): string => {
        if (sentence === null) return text;
        const values: Record<string, string | number> = { ...sentence.values, queue };
        if (sentence.code === 'PROPOSAL_QUEUED' || sentence.code === 'PROPOSAL_WITHHELD') {
            const named = proposalKindLabelKey(String(values.kind), {
                sourceModule: values.module === undefined ? null : String(values.module),
                moduleAction: values.action === undefined ? null : String(values.action),
            });
            values.what = named ? tOf(`agents.${named}` as Key) : t('itemNoun');
            values.title = values.title || t('untitled');
        }
        return tOf(`assistant.sentence.${sentence.code}` as Key, values);
    };

    const tool = (name: string): string => {
        const key = toolKey(name);
        return key ? tOf(key as Key) : name;
    };

    return {
        tool,
        calling: (name) => (toolKey(name) ? `${tool(name)}…` : t('phaseCalling', { tool: name })),
        view: (module, key) => {
            const at = `${MODULE_ASSISTANTS[module]?.texts}.views.${key}` as Key;
            return tOf.has(at) ? tOf(at) : null;
        },
        answer: (state) => {
            const text = state.answer ?? '';
            if (state.answerSentence) return say(state.answerSentence, text);
            // The text of a halted turn ends with the notice in English, which the
            // line below it says in the reader's language.
            const { halt } = state;
            return plainAnswer(halt !== null && text.endsWith(halt) ? text.slice(0, -halt.length) : text);
        },
        halt: (state) => {
            const { outcome = '', limit = null, flagged = [] } = state.haltedBy ?? {};
            if (outcome === 'halted-guard-review' && flagged.length > 0) return t('halted.guardReviewIn', { records: flagged.join(', ') });
            const how = Object.hasOwn(HALTED, outcome) ? HALTED[outcome as keyof typeof HALTED] : undefined;
            // An older server names the bound and not its number.
            if (how === undefined || (how.numbered && limit === null)) return state.halt ?? '';
            return tOf(`assistant.halted.${how.text}` as Key, { limit: limit ?? 0 });
        },
        refusal: (state, text) => say(state.refusalSentence, text),
    };
}
