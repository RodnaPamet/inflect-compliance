/**
 * What an import's mapping still needs before it can be saved, in the order of
 * the page, for a file's mapping and a tracker's. The save used to say only that
 * the mapping was not complete, below a form whose required fields were above it.
 */
import type { CsvColumnMapping, CsvTarget } from '@/lib/pm/import/csv-mapping';

/** One thing to fill in: its words under `modules.pm.import`, and the control that holds it. */
export interface MappingNeed {
    label: string;
    controlId: string;
}

const KEY_PREFIX = /^[A-Z][A-Z0-9]{1,9}$/;

function targetNeeds(target: CsvTarget): MappingNeed[] {
    if (target.kind === 'existing') return target.projectId ? [] : [{ label: 'project', controlId: 'pm-import-target-project' }];
    const needs: MappingNeed[] = [];
    if (!target.teamId) needs.push({ label: 'team', controlId: 'pm-import-target-team' });
    if (!target.name.trim()) needs.push({ label: 'projectName', controlId: 'pm-import-target-name' });
    if (!KEY_PREFIX.test(target.keyPrefix)) needs.push({ label: target.keyPrefix ? 'needs.keyPrefixFormat' : 'keyPrefix', controlId: 'pm-import-target-prefix' });
    return needs;
}

export function mappingNeeds({ target, columns, defaultTypeId }: { target: CsvTarget; columns?: readonly CsvColumnMapping[]; defaultTypeId: string }, defaultTypeLabel = 'defaultType'): MappingNeed[] {
    const needs = targetNeeds(target);
    if (columns && !columns.some((c) => c.target === 'title')) needs.push({ label: 'needs.title', controlId: 'pm-import-column-0' });
    if (!defaultTypeId) needs.push({ label: defaultTypeLabel, controlId: 'pm-import-default-type' });
    return needs;
}

/** What the toast says of them, and the first one's control focused, which brings it into view. */
export function sayMappingNeeds(t: (key: string, values?: Record<string, string>) => string, needs: readonly MappingNeed[]): string {
    if (needs.length === 0) return t('mappingInvalid');
    document.getElementById(needs[0]!.controlId)?.focus();
    return t('needs.fillIn', { fields: needs.map((n) => t(n.label)).join(', ') });
}
