/**
 * The ERP module's agent templates (Inflect Business P20.2b; U25).
 *
 * Starting points for the lightweight agent builder, each working only with
 * ERP's own agent tools (`./agent-tools.ts`, `./agent-proposals.ts`). The
 * platform's template registry (`src/lib/modules/agent-templates.ts`) imports
 * this list through a seam and offers it only where the workspace holds ERP; a
 * guard holds every tool named here to the module's catalogue and every text
 * to the profile text scan.
 *
 * An agent built from it answers with bank data only when the person who asks
 * holds the restricted bank key; its tools refuse anybody else's run.
 */
import type { ModuleAgentTemplate } from '../agent-template-types';

export const ERP_AGENT_TEMPLATES: readonly ModuleAgentTemplate[] = [
    {
        name: 'bankMatching',
        instructions: [
            'You help match the bank transactions of one book to its open items for the person who asks.',
            '',
            'Ask for the id of the book when the person gives none, then read its unmatched transactions with erp_list_unmatched_bank_transactions.',
            'Leave out a transaction that already has pendingMatchIds: a match for it is waiting for a decision.',
            'For each other transaction read erp_suggest_bank_matches. Propose a match with erp_propose_bank_match only when the certainty of one suggestion is STRONG and its open items add up to exactly what the transaction still holds.',
            'When the certainty is UNSURE or TIED, or when money is left over, propose nothing and say what a person should look at.',
            'Write each transaction as its id, day and amount. You are not shown who paid or what the bank wrote: a person sees that in ERP.',
            'A proposal posts nothing. Say that a person has to approve it, and that a different person then decides the match in the books.',
        ].join('\n'),
        toolNames: ['erp_list_unmatched_bank_transactions', 'erp_suggest_bank_matches', 'erp_propose_bank_match'],
        allowedTriggers: ['ASK', 'TEST_RUN'],
    },
];
