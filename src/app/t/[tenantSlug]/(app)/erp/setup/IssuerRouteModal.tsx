'use client';

/** From which day Inflect issues the invoices (Inflect Business). Until that day an invoice is held. */
import { useState } from 'react';
import { routesPath } from '@/lib/erp/setup-ui';
import { ActModal } from '../_shared/ActModal';
import { useDocAct } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { DateField } from './fields';
import { useFieldRefusal } from './use-field-refusal';

const FIELDS = ['effectiveFrom'] as const;
const REFUSALS = {
    ERP_BOOK_ARCHIVED: 'erp.setup.refusal.ERP_BOOK_ARCHIVED',
    ERP_ROUTE_OVERLAP: 'erp.setup.refusal.ERP_ROUTE_OVERLAP',
    ERP_ROUTE_UNCHANGED: 'erp.setup.refusal.ERP_ROUTE_UNCHANGED',
    ERP_ROUTE_IN_CLOSED_PERIOD: 'erp.setup.refusal.ERP_ROUTE_IN_CLOSED_PERIOD',
    ERP_ROUTE_BEHIND_BOUND_SOURCES: 'erp.setup.refusal.ERP_ROUTE_BEHIND_BOUND_SOURCES',
} as const;

export function IssuerRouteModal({ bookId, firstDay, onClose, onDone }: {
    bookId: string;
    /** The day the form starts with. */
    firstDay: string;
    onClose: () => void;
    onDone: (message: string) => void;
}) {
    const t = useErpT();
    const [effectiveFrom, setEffectiveFrom] = useState(firstDay);
    const field = useFieldRefusal('route', FIELDS);
    const act = useDocAct('erp-route', REFUSALS, { explain: field.explain });

    async function save() {
        if (!effectiveFrom) {
            act.setError(field.point('effectiveFrom'));
            return;
        }
        if (await act.send(routesPath(bookId), { issuer: 'NATIVE_ERP', effectiveFrom })) onDone(t('erp.setup.route.done'));
    }

    return (
        <ActModal
            id="erp-setup-route-form"
            title={t('erp.setup.route.title')}
            description={t('erp.setup.route.description')}
            confirm={t('erp.setup.route.confirm')}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            <DateField
                id="erp-setup-route-from"
                label={t('erp.setup.route.effectiveFrom')}
                description={t('erp.setup.route.effectiveFromHint')}
                error={field.errorOf('effectiveFrom')}
                value={effectiveFrom}
                onChange={(value) => {
                    field.clear();
                    setEffectiveFrom(value);
                }}
            />
        </ActModal>
    );
}
