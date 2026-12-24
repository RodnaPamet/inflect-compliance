/**
 * The Memory page says when an agent holds the most memories it can. Its copy
 * of the limit is client code, because the repository is server code, so this
 * holds the copy and both languages' sentences to the repository's number.
 */
import { AGENT_MEMORY_LIST_MAX, AGENT_MEMORY_MAX_LIVE } from '@/app-layer/repositories/AgentMemoryRepository';
import { MEMORY_LIVE_LIMIT } from '@/app/t/[tenantSlug]/(app)/agents/memory/memory-ui';

import { catalogValue } from '../helpers/catalog-translator';

it('the page’s limit is the store’s', () => {
    expect(MEMORY_LIVE_LIMIT).toBe(AGENT_MEMORY_MAX_LIVE);
});

it.each(['en', 'bg'] as const)('%s: the notices state the store’s numbers', (locale) => {
    expect(catalogValue(locale, 'agents.memory.sheet.full')).toContain(String(AGENT_MEMORY_MAX_LIVE));
    expect(catalogValue(locale, 'agents.memory.sheet.truncated')).toContain(String(AGENT_MEMORY_LIST_MAX));
});
