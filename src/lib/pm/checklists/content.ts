/**
 * A checklist version's canonical content (Islestone module A33a; Islestone's
 * `src/lib/checklists/content.ts`, sub-phase 4.5a, same licensor; its owner
 * decision 468): the one serialisation its `contentHash` and each section's
 * are computed over. Pure and client-safe; the hash itself is SHA-256 on the
 * server (`src/app-layer/domain/pm/checklist-version.ts`).
 *
 * The form is arrays in a fixed field order with a domain line in front, so a
 * field added later changes the domain rather than the meaning of an old hash.
 *
 * - A version's content is everything it holds: its name, description, and every
 *   section and check with all their fields.
 * - A section's content is what a sign-off vouches for (a move to a newer
 *   version carries a sign-off over an equal section hash): its title, its rule
 *   and its checks in order, each by `checkKey` with its title, guidance and
 *   three rules. The suggested signer and a check's failure-item type are left
 *   out: neither changes what a result means.
 */
import type { ChecklistCheckData, ChecklistSectionData } from './types';

export const CHECKLIST_VERSION_HASH_DOMAIN = 'pm-checklist-version/1';
export const CHECKLIST_SECTION_HASH_DOMAIN = 'pm-checklist-section/1';

export interface CanonicalVersionContent {
    name: string;
    description: string | null;
    sections: ReadonlyArray<ChecklistSectionData>;
}

function checkRules(c: ChecklistCheckData): [string, string, string | null, boolean, boolean, boolean] {
    return [c.checkKey, c.title, c.guidance, c.evidenceRequired, c.failNeedsWorkItem, c.notApplicableAllowed];
}

/** The text a section's `contentHash` is taken over. */
export function canonicalSection(section: Pick<ChecklistSectionData, 'title' | 'signOffRequired' | 'checks'>): string {
    return `${CHECKLIST_SECTION_HASH_DOMAIN}\n${JSON.stringify([section.title, section.signOffRequired, section.checks.map(checkRules)])}`;
}

/** The text a version's `contentHash` is taken over. */
export function canonicalVersion(content: CanonicalVersionContent): string {
    const sections = content.sections.map((s) => [
        s.sectionKey,
        s.title,
        s.signOffRequired,
        s.defaultSignerUserId,
        s.checks.map((c) => [...checkRules(c), c.workItemTypeId]),
    ]);
    return `${CHECKLIST_VERSION_HASH_DOMAIN}\n${JSON.stringify([content.name, content.description, sections])}`;
}
