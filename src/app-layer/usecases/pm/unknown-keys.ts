/**
 * The work item keys an agent's words name that no work item has (gate H7).
 *
 * A model can write a key nobody gave it, and everybody who sees the item reads
 * its words. A key counts only where its first part is a project the reader may
 * see, under its name of now or of before: `ISO-27001` is no work item, and
 * whether a hidden project has an item is not told by what this leaves out. Of a
 * visible project, an item that was deleted, or moved to where the reader cannot
 * follow, reads as one that never was.
 */
import { MAX_KEY_NUMBER, parseKey } from '@/app-layer/domain/pm/work-item-key';
import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

/** A key as the module writes it: in capitals, and whole. */
const KEYS = /(?<![\p{L}\p{N}_-])[A-Z][A-Z0-9]{1,9}-\d{1,10}(?![\p{L}\p{N}_]|-\p{N})/gu;
/** The keys looked at in one text. A text of more is a list, whose first ones say enough. */
const KEYS_LOOKED_AT = 50;
/** The keys looked up for all texts together; of one beyond them nothing is said. */
const KEYS_ASKED = 1000;

/** The keys `text` names, each once and in its order. */
export function keysNamedIn(text: string): string[] {
    return [...new Set([...text.matchAll(KEYS)].map((m) => m[0]))].slice(0, KEYS_LOOKED_AT);
}

/** For each text, the keys in it that are no work item of a project the reader sees. */
export async function unknownKeysIn(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, texts: readonly string[]): Promise<string[][]> {
    const named = texts.map(keysNamedIn);
    const parsed = new Map([...new Set(named.flat())].slice(0, KEYS_ASKED).map((key) => [key, parseKey(key)]));
    const prefixes = [...new Set([...parsed.values()].flatMap((p) => p?.prefix ?? []))];
    if (prefixes.length === 0) return named.map(() => []);

    const projects = await ProjectRepository.visibleByPrefixes(db, ctx, v, prefixes);
    const wanted = new Map<string, Set<number>>();
    for (const key of parsed.values()) {
        const projectId = key && projects.get(key.prefix);
        if (projectId) wanted.set(projectId, (wanted.get(projectId) ?? new Set()).add(key.number));
    }
    const held = await WorkItemRepository.numbersHeld(db, ctx, v, [...wanted].map(([projectId, numbers]) => ({ projectId, numbers: [...numbers] })));
    const unknown = (key: string): boolean => {
        if (!parsed.has(key)) return false;
        const at = parsed.get(key);
        // A number no key can carry names nothing either, where the project is one of ours.
        if (!at) return Number(key.split('-')[1]) > MAX_KEY_NUMBER && projects.has(key.split('-')[0]!);
        const projectId = projects.get(at.prefix);
        return projectId !== undefined && !held.get(projectId)?.has(at.number);
    };
    return named.map((keys) => keys.filter(unknown));
}
