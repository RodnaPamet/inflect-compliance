/**
 * The agent memory refusals reach a Bulgarian reader in Bulgarian.
 *
 * They are written through neither an error factory nor an error class, so the
 * collector reads their two files by name (`NAMED_REFUSALS`). This drives each
 * profile-memory rule and translates what it says, and holds that the
 * collector still finds the usecase's own sentences.
 */
import { collectErrorSources, NAMED_REFUSALS } from '../../../scripts/error-i18n/sources';
import {
    checkProfileMemory,
    checkProfileMemoryTools,
    PROFILE_MEMORY_OFF,
    type ProfileMemoryRefusal,
} from '@/lib/agentic/memory/profile-memory';
import { translateErrorMessage } from '@/lib/error-i18n/translate';

const RECALLS = { mode: 'RECALL', retentionDays: null, categories: ['FACT'] } as const;

/** One input per refusal; a `Record` so a new refusal needs one before this compiles. */
const REFUSED: Record<ProfileMemoryRefusal, () => ReturnType<typeof checkProfileMemory> | ReturnType<typeof checkProfileMemoryTools>> = {
    MEMORY_MODE_UNKNOWN: () => checkProfileMemory({ mode: 'ALWAYS' }),
    MEMORY_RETENTION_REQUIRED: () => checkProfileMemory({ mode: 'RECALL_AND_REMEMBER', categories: ['FACT'] }),
    MEMORY_RETENTION_NOT_ON_LADDER: () =>
        checkProfileMemory({ mode: 'RECALL_AND_REMEMBER', retentionDays: 8, categories: ['FACT'] }),
    MEMORY_RETENTION_WITHOUT_REMEMBER: () => checkProfileMemory({ mode: 'RECALL', retentionDays: 30, categories: ['FACT'] }),
    MEMORY_CATEGORIES_REQUIRED: () => checkProfileMemory({ mode: 'RECALL', categories: [] }),
    MEMORY_CATEGORY_UNKNOWN: () => checkProfileMemory({ mode: 'RECALL', categories: ['SECRET'] }),
    MEMORY_CATEGORIES_WITHOUT_MEMORY: () => checkProfileMemory({ mode: 'OFF', categories: ['FACT'] }),
    MEMORY_RECALL_TOOL_REQUIRED: () => checkProfileMemoryTools(RECALLS, []),
    MEMORY_RECALL_TOOL_WITHOUT_RECALL: () => checkProfileMemoryTools(PROFILE_MEMORY_OFF, ['recall_memory']),
};

it.each(Object.entries(REFUSED))('%s is worded in Bulgarian', (reason, run) => {
    const checked = run();
    if (checked.ok) throw new Error(`${reason} was not refused`);
    expect(checked.reason).toBe(reason);
    const shown = translateErrorMessage('bg', checked.message);
    expect(shown).not.toBe(checked.message);
    expect(shown).toMatch(/[а-я]/);
});

it('the collector reads both files, the delete refusal a person can meet included', () => {
    const files = Object.keys(NAMED_REFUSALS);
    const found = collectErrorSources(files).filter((s) => s.sites.some((site) => files.some((f) => site.startsWith(`${f}:`))));
    const sentences = found.map((s) => s.source);
    expect(sentences).toEqual(
        expect.arrayContaining([
            'This agent has no such memory.',
            'Only a person may remove what an agent remembers.',
            'Memory is one of {0}.',
        ]),
    );
    expect(translateErrorMessage('bg', 'This agent has no such memory.')).toBe('Този агент няма такъв спомен.');
});
