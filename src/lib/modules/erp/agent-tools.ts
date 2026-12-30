/**
 * The ERP module's agent tools (Inflect Business P02.2b, P20.2b; U25).
 *
 * A module declares its agent tools here, as data typed by the shared tool
 * types, and the one tool registry (`src/lib/mcp/tools/registry.ts`) offers
 * them only to a request whose workspace holds the module. Every tool must
 * name a permission key of this module in `authorize.keys`
 * (`tests/unit/module-permission-keys.test.ts`): the key is switched off
 * wherever the module is not held, so the funnel refuses the call even if the
 * offer were wrong. Handlers call the module's own usecases; nothing here may
 * load a model SDK or any runtime code of the engine.
 *
 * The bank tools ask for `erp.bank_view`, the restricted key an OWNER gives a
 * person (owner decision U20), beside the key that reads the books, exactly as
 * the bank screens do. Being granted a tool never gives an agent that key. No
 * role, custom role or API key scope carries it either, so these tools answer
 * only in a run a person who holds it started while signed in, and refuse
 * every call that authenticates with an API key, an agent's own key included.
 *
 * What a tool answers goes to the configured model provider and may be quoted
 * in an answer other people read. So neither tool returns what the bank wrote:
 * no payer, description, payment reference, account number or transaction id
 * of the bank's. The ranking reads those on the server, and the agent gets the
 * reasons it found (`REFERENCE`, `COUNTERPARTY_NAME`, …) instead.
 *
 * The names are copied into the leaf catalogue (`MCP_MODULE_READ_TOOL_NAMES`
 * in `src/lib/mcp/tool-catalogue.ts`), which a guard holds equal to this list.
 * Every argument schema is strict: a member a tool does not take is refused,
 * never ignored.
 */
import { z } from 'zod';

import type { McpReadTool } from '@/lib/mcp/tools/types';
import { listErpBankMovements, suggestErpBankMatches } from '@/app-layer/usecases/erp/bank-matches';

const id = z.string().min(1).max(64);

/** What a tool says about a bank transaction: its figures, and nothing the bank wrote. */
function transactionFacts(m: { id: string; bankAccountId: string; bookingDay: string; amount: string; remaining: string; currency: string }) {
    return { id: m.id, bankAccountId: m.bankAccountId, bookingDay: m.bookingDay, amount: m.amount, remaining: m.remaining, currency: m.currency };
}

const unmatchedArgs = z
    .object({
        bookId: id,
        bankAccountId: id.optional(),
        limit: z.number().int().min(1).max(50).optional(),
        cursor: id.optional(),
    })
    .strict();

export const erpListUnmatchedBankTransactionsTool: McpReadTool<z.infer<typeof unmatchedArgs>> = {
    name: 'erp_list_unmatched_bank_transactions',
    description:
        "One book's bank transactions that still hold unmatched money, newest first, a page at a time. Each " +
        'gives what is left unmatched (signed as cash, money in is positive), the matches already waiting for ' +
        'a decision (pendingMatchIds) and how certain the best suggestion is. What the bank wrote about a ' +
        'transaction (its payer and texts) is not returned: a person sees it in ERP. Read-only.',
    inputSchema: {
        type: 'object',
        properties: {
            bookId: { type: 'string', description: "The book's id." },
            bankAccountId: { type: 'string', description: 'Only the transactions of this bank account.' },
            limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Transactions on the page. Default 20.' },
            cursor: { type: 'string', description: "The previous page's nextCursor." },
        },
        required: ['bookId'],
        additionalProperties: false,
    },
    argsSchema: unmatchedArgs,
    resourceScope: { resource: 'erp_accounting', action: 'read' },
    // The route takes `erp.bank_view`; the usecase also asks the key that reads the books.
    authorize: {
        keys: ['erp.bank_view', 'erp_accounting.view'],
        basis: 'effective',
        mirrors: 'GET /api/t/:slug/erp/books/:bookId/bank-movements',
    },
    run: async (ctx, args) => {
        const page = await listErpBankMovements(ctx, args.bookId, {
            state: 'OPEN',
            limit: args.limit ?? 20,
            ...(args.bankAccountId ? { bankAccountId: args.bankAccountId } : {}),
            ...(args.cursor ? { cursor: args.cursor } : {}),
        });
        return {
            bookId: page.bookId, matchingActive: page.matchingActive, nextCursor: page.nextCursor,
            items: page.items.map((m) => ({ ...transactionFacts(m), pendingMatchIds: m.pendingMatchIds, suggestion: m.suggestion })),
        };
    },
};

const suggestArgs = z.object({ bankTransactionId: id }).strict();

export const erpSuggestBankMatchesTool: McpReadTool<z.infer<typeof suggestArgs>> = {
    name: 'erp_suggest_bank_matches',
    description:
        'What one bank transaction may have paid, ranked: the open items with their amounts, the reasons, how ' +
        'certain each suggestion is and what it would leave open. A suggestion is not a match, and an ' +
        'uncertain or tied one says so. The reasons were worked out from what the bank wrote, which is not ' +
        'returned: a person sees it in ERP. Read-only.',
    inputSchema: {
        type: 'object',
        properties: { bankTransactionId: { type: 'string', description: "The bank transaction's id." } },
        required: ['bankTransactionId'],
        additionalProperties: false,
    },
    argsSchema: suggestArgs,
    resourceScope: { resource: 'erp_accounting', action: 'read' },
    // The route takes `erp.bank_view`; the usecase also asks the key that reads the books.
    authorize: {
        keys: ['erp.bank_view', 'erp_accounting.view'],
        basis: 'effective',
        mirrors: 'GET /api/t/:slug/erp/bank-movements/:movementId/suggestions',
    },
    run: async (ctx, args) => {
        const { movement, bookCurrency, itemsTruncated, suggestions, mayRepeat } = await suggestErpBankMatches(ctx, args.bankTransactionId);
        return {
            transaction: transactionFacts(movement), bookCurrency, itemsTruncated, suggestions,
            // Named one by one, as above: the usecase answers the bank screen, which shows a person the bank's words.
            mayRepeat: mayRepeat.map((m) => ({ id: m.id, bankAccountId: m.bankAccountId, bookingDay: m.bookingDay, amount: m.amount, currency: m.currency })),
        };
    },
};

/** Every tool ERP declares, in the order a catalogue lists them. */
export const ERP_AGENT_TOOLS = [
    erpListUnmatchedBankTransactionsTool,
    erpSuggestBankMatchesTool,
] as ReadonlyArray<McpReadTool<unknown>>;
