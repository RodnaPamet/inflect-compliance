'use client';

/**
 * A Linear import's mapping (Islestone module A40b; Islestone's sub-phase 5.5c as
 * its owner decisions 724 and 727 describe it, never built there): beside what
 * every tracker's import maps (`TrackerMapping.tsx`), each of Linear's relation
 * types as Blocks, Relates or nothing. Linear has no issue types, and its
 * priorities are the module's own, so neither is mapped. A state's suggestion is
 * the same name, else a state of the category its type means. Loaded with a Linear
 * import's page alone.
 */
import { useTranslations } from 'next-intl';

import { LINEAR_LINK_TYPES, LinearMappingSchema, suggestLinearStatuses, type LinearMapping } from '@/lib/pm/import/linear-mapping';
import type { LinearImportView, WorkImportDto } from '@/lib/pm/import/types';

import { TrackerMappingEditor, ValueMap } from './TrackerMapping';

/** The state types with words of their own; one Linear adds later shows as Linear writes it. */
const STATE_TYPES: ReadonlySet<string> = new Set(['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled', 'duplicate']);
const NO_LINKS: LinearMapping['links'] = { blocks: 'ignore', related: 'ignore', duplicate: 'ignore', similar: 'ignore' };

function initialMapping({ mapping, catalogue }: LinearImportView): LinearMapping {
    return (
        mapping ?? {
            version: 1,
            kind: 'linear',
            target: { kind: 'new', teamId: '', name: catalogue.team.name.slice(0, 100), keyPrefix: catalogue.team.key.slice(0, 10) },
            statuses: {},
            types: {},
            defaultTypeId: '',
            priorities: {},
            links: { blocks: 'BLOCKS', related: 'RELATES', duplicate: 'RELATES', similar: 'ignore' },
            defaults: {},
        }
    );
}

export function LinearMappingEditor({ imp }: { imp: WorkImportDto }) {
    const t = useTranslations('modules.pm.import');
    const { catalogue } = imp.linear!;
    return (
        <TrackerMappingEditor<LinearMapping>
            imp={imp}
            initial={() => initialMapping(imp.linear!)}
            parse={(draft) => LinearMappingSchema.safeParse(draft).data ?? null}
            statusRows={catalogue.statuses.map((s) => ({ id: s.id, label: t('jira.statusLabel', { name: s.name, category: STATE_TYPES.has(s.type) ? t(`linear.stateType.${s.type}`) : s.type }) }))}
            suggest={(d, states) => ({ ...d, statuses: { ...suggestLinearStatuses(catalogue.statuses, states), ...d.statuses } })}
        >
            {({ draft, change, disabled, linkOptions }) => (
                <ValueMap
                    id="pm-import-linear-links"
                    title={t('linear.links')}
                    description={t('linear.linksHint')}
                    rows={LINEAR_LINK_TYPES.map((type) => ({ id: type, label: t(`linear.linkType.${type}`) }))}
                    map={draft.links}
                    options={linkOptions}
                    unmapped={t('jira.link.ignore')}
                    disabled={disabled}
                    onChange={(next) => change({ links: { ...NO_LINKS, ...(next as Partial<LinearMapping['links']>) } })}
                />
            )}
        </TrackerMappingEditor>
    );
}
