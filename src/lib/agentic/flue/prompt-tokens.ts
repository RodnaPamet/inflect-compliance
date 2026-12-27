/**
 * How many tokens a model call READ, as Flue's runtime reports it.
 *
 * The runtime sends Anthropic's prompt caching on by default and splits the
 * prompt three ways: `input` is what was neither read from the cache nor
 * written to it, which on a cached conversation is two or three tokens. The
 * decision log's `tokensIn` is the whole prompt, as the Tool Runner's and
 * Managed Agents' rows already are. Until 2026-12-26 Flue's rows held `input`
 * alone: 138 tokens over 45 calls whose runs were charged 287,156.
 *
 * No imports: `agent.ts` is loaded by the ESM runtime and takes this too.
 */
export function promptTokensOf(usage: { readonly input: number; readonly cacheRead?: number; readonly cacheWrite?: number }): number {
    return usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
}
