'use client';

/**
 * A list's audience (Inflect Business P09.1b): who a campaign on the whole
 * list, or on one of its segments, would reach now, and how many each rule
 * keeps out. It is decided again on every read; nothing is stored.
 */
import { useState } from 'react';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCrmT } from '../../../_shared/use-crm-ui';
import { AudienceSummary } from '../../AudienceSummary';
import { listAudiencePath, type AudienceWire } from '../../marketing-ui';
import { WHOLE_LIST, serverSentenceOf, useSegmentOptions } from '../../use-marketing';

export function AudienceTab({ listId }: { listId: string }) {
    const t = useCrmT();
    const [segmentId, setSegmentId] = useState<string>(WHOLE_LIST);
    const segments = useSegmentOptions(listId);
    const segment = segmentId === WHOLE_LIST ? null : segmentId;
    const read = useTenantSWR<AudienceWire>(listAudiencePath(listId, segment));

    return (
        <div className="space-y-default" id="crm-marketing-list-audience-tab">
            <div className="max-w-sm">
                <FormField label={t('crm.marketing.lists.detail.audienceFor')}>
                    <Combobox
                        hideSearch
                        matchTriggerWidth
                        options={segments.options}
                        selected={segments.options.find((o) => o.value === segmentId) ?? null}
                        setSelected={(o) => setSegmentId(o?.value ?? WHOLE_LIST)}
                        id="crm-marketing-list-audience-segment"
                    />
                </FormField>
            </div>
            <AudienceSummary
                key={segmentId}
                audience={read.data}
                failed={Boolean(read.error) && !read.data}
                failedMessage={serverSentenceOf(read.error)}
                pageAfter={(cursor) => listAudiencePath(listId, segment, cursor)}
                idPrefix="crm-marketing-list-audience"
            />
        </div>
    );
}
