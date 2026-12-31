'use client';

/** Put a customer or supplier away, or bring it back. Nothing is deleted. */
import { partyPath, type PartyRole, type PartyRow } from '@/lib/erp/parties-ui';
import { ActModal } from '../_shared/ActModal';
import { useErpT } from '../_shared/use-erp-ui';
import { usePartyAct } from './use-party-act';

export function PartyStatusModal({ role, party, onClose, onStale, onDone }: {
    role: PartyRole;
    party: PartyRow;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useErpT();
    const act = usePartyAct(role, onStale);
    const archiving = party.status === 'ACTIVE';
    const words = archiving ? 'archive' : 'restore';
    const save = async () => {
        const status = archiving ? 'ARCHIVED' : 'ACTIVE';
        if (await act.send(partyPath(role, party.id), { expectedVersion: party.version, status }, 'PATCH')) onDone();
    };
    return (
        <ActModal
            id="erp-party-status"
            title={t(`erp.parties.${words}.title.${role}`)}
            description={t(`erp.parties.${words}.description`, { name: party.legalName })}
            confirm={t(`erp.parties.${words}.confirm.${role}`)}
            danger={archiving}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        />
    );
}
