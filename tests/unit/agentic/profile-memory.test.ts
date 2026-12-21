/**
 * An agent profile version's memory settings (agent memory, Step 2): the pure
 * rule every save, approval and run reads, and its parity with the CHECKs of
 * migration `20261220150000_agent_profile_memory`.
 */
import fs from 'node:fs';
import path from 'node:path';

import { AGENT_MEMORY_CATEGORIES } from '@/lib/agentic/memory/categories';
import {
    PROFILE_MEMORY_MODES,
    PROFILE_MEMORY_OFF,
    PROFILE_MEMORY_RETENTION_DAYS,
    checkProfileMemory,
    checkProfileMemoryTools,
    effectiveProfileMemory,
    parseStoredProfileMemory,
    storedProfileMemory,
} from '@/lib/agentic/memory/profile-memory';

const refusal = (input: Parameters<typeof checkProfileMemory>[0]) => {
    const r = checkProfileMemory(input);
    return r.ok ? null : r.reason;
};

describe('checkProfileMemory', () => {
    it('absent settings are OFF', () => {
        expect(checkProfileMemory(undefined)).toEqual({ ok: true, memory: PROFILE_MEMORY_OFF });
        expect(checkProfileMemory(null)).toEqual({ ok: true, memory: PROFILE_MEMORY_OFF });
        expect(checkProfileMemory({ mode: 'OFF' })).toEqual({ ok: true, memory: PROFILE_MEMORY_OFF });
    });

    it('returns the canonical form: categories in the list order, deduplicated', () => {
        const r = checkProfileMemory({
            mode: 'RECALL_AND_REMEMBER',
            retentionDays: 90,
            categories: ['OUTCOME', 'FACT', ' FACT '],
        });
        expect(r).toEqual({
            ok: true,
            memory: { mode: 'RECALL_AND_REMEMBER', retentionDays: 90, categories: ['FACT', 'OUTCOME'] },
        });
        expect(checkProfileMemory({ mode: 'RECALL', categories: ['PROCEDURE'] })).toEqual({
            ok: true,
            memory: { mode: 'RECALL', retentionDays: null, categories: ['PROCEDURE'] },
        });
    });

    it('refuses every broken setting by name, never dropping or guessing', () => {
        expect(refusal({ mode: 'ALWAYS' })).toBe('MEMORY_MODE_UNKNOWN');
        expect(refusal({ mode: 'off' })).toBe('MEMORY_MODE_UNKNOWN');
        expect(refusal({ mode: 'RECALL_AND_REMEMBER', categories: ['FACT'] })).toBe('MEMORY_RETENTION_REQUIRED');
        expect(refusal({ mode: 'RECALL_AND_REMEMBER', retentionDays: 45, categories: ['FACT'] })).toBe(
            'MEMORY_RETENTION_NOT_ON_LADDER',
        );
        expect(refusal({ mode: 'RECALL_AND_REMEMBER', retentionDays: 0, categories: ['FACT'] })).toBe(
            'MEMORY_RETENTION_NOT_ON_LADDER',
        );
        expect(refusal({ mode: 'RECALL', retentionDays: 30, categories: ['FACT'] })).toBe(
            'MEMORY_RETENTION_WITHOUT_REMEMBER',
        );
        expect(refusal({ mode: 'OFF', retentionDays: 30 })).toBe('MEMORY_RETENTION_WITHOUT_REMEMBER');
        expect(refusal({ mode: 'RECALL' })).toBe('MEMORY_CATEGORIES_REQUIRED');
        expect(refusal({ mode: 'RECALL', categories: [] })).toBe('MEMORY_CATEGORIES_REQUIRED');
        expect(refusal({ mode: 'RECALL', categories: ['HEALTH'] })).toBe('MEMORY_CATEGORY_UNKNOWN');
        expect(refusal({ mode: 'OFF', categories: ['FACT'] })).toBe('MEMORY_CATEGORIES_WITHOUT_MEMORY');
    });

    it('accepts every rung of the retention ladder', () => {
        for (const days of PROFILE_MEMORY_RETENTION_DAYS) {
            expect(refusal({ mode: 'RECALL_AND_REMEMBER', retentionDays: days, categories: ['FACT'] })).toBeNull();
        }
    });
});

describe('parseStoredProfileMemory', () => {
    it('reads back exactly what the writer stores', () => {
        for (const memory of [
            PROFILE_MEMORY_OFF,
            { mode: 'RECALL' as const, retentionDays: null, categories: ['FACT' as const] },
            { mode: 'RECALL_AND_REMEMBER' as const, retentionDays: 365 as const, categories: [...AGENT_MEMORY_CATEGORIES] },
        ]) {
            expect(parseStoredProfileMemory(storedProfileMemory(memory))).toEqual(memory);
        }
    });

    it('is null for anything this build would not have written', () => {
        expect(parseStoredProfileMemory({ memoryMode: 'SOMETIMES', memoryRetentionDays: null, memoryCategories: [] })).toBeNull();
        // Right values, wrong order: not the canonical form.
        expect(
            parseStoredProfileMemory({ memoryMode: 'RECALL', memoryRetentionDays: null, memoryCategories: ['OUTCOME', 'FACT'] }),
        ).toBeNull();
        expect(
            parseStoredProfileMemory({ memoryMode: 'RECALL_AND_REMEMBER', memoryRetentionDays: 45, memoryCategories: ['FACT'] }),
        ).toBeNull();
    });
});

describe('effectiveProfileMemory — the one rule', () => {
    const remembers = { mode: 'RECALL_AND_REMEMBER' as const, retentionDays: 30 as const, categories: ['FACT' as const] };

    it('a version that asks for nothing is OFF, whatever the workspace says', () => {
        expect(effectiveProfileMemory(PROFILE_MEMORY_OFF, true)).toEqual({ mode: 'OFF', basis: 'VERSION_OFF' });
        expect(effectiveProfileMemory(PROFILE_MEMORY_OFF, false)).toEqual({ mode: 'OFF', basis: 'VERSION_OFF' });
    });

    it('the workspace switch can only take memory away', () => {
        expect(effectiveProfileMemory(remembers, false)).toEqual({ mode: 'OFF', basis: 'WORKSPACE_OFF' });
        expect(effectiveProfileMemory(remembers, true)).toEqual({ mode: 'RECALL_AND_REMEMBER', basis: 'ON' });
    });
});

describe('parity with the migration CHECK', () => {
    const sql = fs.readFileSync(
        path.join(process.cwd(), 'prisma/migrations/20261220150000_agent_profile_memory/migration.sql'),
        'utf8',
    );
    const check = sql.slice(sql.indexOf('"AgentProfileVersion_memory_shape"'), sql.indexOf('-- ─── 2.'));

    it('holds the same modes, retention ladder and categories', () => {
        const quoted = (fragment: RegExp) =>
            [...(check.match(fragment)?.[1] ?? '').matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
        expect(quoted(/"memoryMode" IN \(([^)]*)\)/)).toEqual([...PROFILE_MEMORY_MODES]);
        expect(quoted(/<@ ARRAY\[([^\]]*)\]/)).toEqual([...AGENT_MEMORY_CATEGORIES]);
        const ladder = check.match(/"memoryRetentionDays" IN \(([^)]*)\)/)?.[1] ?? '';
        expect(ladder.split(',').map((d) => Number(d.trim()))).toEqual([...PROFILE_MEMORY_RETENTION_DAYS]);
    });

    it('freezes the three columns with the rest of the version', () => {
        // The trigger's frozen-settings comparison, read as two column lists.
        const frozen = sql.slice(sql.indexOf('IF ROW('), sql.indexOf("a version''s settings never change"));
        const columns = (side: 'NEW' | 'OLD') => [...frozen.matchAll(new RegExp(`${side}\\."(\\w+)"`, 'g'))].map((m) => m[1]);
        expect(columns('NEW')).toEqual(columns('OLD'));
        expect(columns('NEW')).toEqual(expect.arrayContaining(['memoryMode', 'memoryRetentionDays', 'memoryCategories']));
    });
});

describe('checkProfileMemoryTools (Step 5): the mode and the version’s tools agree', () => {
    const recall = { mode: 'RECALL', retentionDays: null, categories: ['FACT'] } as const;
    const reason = (memory: Parameters<typeof checkProfileMemoryTools>[0], tools: string[]) => {
        const r = checkProfileMemoryTools(memory, tools);
        return r.ok ? null : r.reason;
    };

    it('a version that recalls names recall_memory', () => {
        expect(reason(recall, ['list_risks', 'recall_memory'])).toBeNull();
        expect(reason(recall, ['list_risks'])).toBe('MEMORY_RECALL_TOOL_REQUIRED');
        expect(
            reason({ mode: 'RECALL_AND_REMEMBER', retentionDays: 30, categories: ['FACT'] }, ['list_risks']),
        ).toBe('MEMORY_RECALL_TOOL_REQUIRED');
    });

    it('a version with memory off does not name it', () => {
        expect(reason(PROFILE_MEMORY_OFF, ['list_risks'])).toBeNull();
        expect(reason(PROFILE_MEMORY_OFF, ['recall_memory'])).toBe('MEMORY_RECALL_TOOL_WITHOUT_RECALL');
    });
});
