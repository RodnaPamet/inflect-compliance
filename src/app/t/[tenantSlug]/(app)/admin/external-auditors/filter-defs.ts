/**
 * Filter configuration for the External auditors pane (#6044): the grant's
 * state, applied client-side to the server's rows. Takes its labels
 * ready-made, so every message key is spelled in the client where the i18n
 * guard can bind it.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
import { CircleHalfDottedClock } from '@inflect/ui/components/ui/icons/glyphs';

export const EXTERNAL_AUDITOR_STATE_KEYS = [
    'INVITED',
    'INVITE_EXPIRED',
    'ACTIVE',
    'INACTIVE',
    'EXPIRED',
    'REVOKED',
    'CLOSED',
] as const;

export interface ExternalAuditorFilterLabels {
    group: string;
    state: string;
    stateDesc: string;
    stateOptions: Record<(typeof EXTERNAL_AUDITOR_STATE_KEYS)[number], string>;
}

function filterDefsInput(l: ExternalAuditorFilterLabels) {
    return {
        state: {
            label: l.state,
            description: l.stateDesc,
            group: l.group,
            icon: CircleHalfDottedClock,
            options: optionsFromEnum(l.stateOptions),
            multiple: true,
            resetBehavior: 'clearable',
        },
    } as const;
}

export const EXTERNAL_AUDITOR_FILTER_KEYS = ['state'] as const;

export function buildExternalAuditorFilters(labels: ExternalAuditorFilterLabels) {
    return createTypedFilterDefs()(filterDefsInput(labels)).filters;
}
