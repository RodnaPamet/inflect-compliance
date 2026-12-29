import type { PlacedFact } from '@/app-layer/ai/assistant/memory';

export const MEMORIES = '/assistant/memories';

/** What the assistant remembers as the server sends it (`MyMemories`), with its times as text. */
export interface MemoryWire {
    readonly id: string;
    readonly text: string;
    readonly learned: boolean;
    readonly savedAt: string;
}
export interface MemoriesWire {
    readonly facts: readonly MemoryWire[];
    readonly chars: number;
    readonly maxFacts: number;
    readonly maxChars: number;
}
export interface MemoriesAddedWire {
    readonly facts: readonly PlacedFact[];
    readonly added: number;
}
