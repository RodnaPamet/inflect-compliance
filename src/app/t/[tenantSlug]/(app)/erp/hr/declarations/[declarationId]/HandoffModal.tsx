'use client';

/** Hand every waiting form of the declaration over to the person who files it (Inflect Business P24). Nothing is sent by this. */
import { useState } from 'react';
import { FILING_ATTEMPTS_PATH } from '@/lib/erp/declarations/declarations-ui';
import { isSha256 } from '@/lib/erp/filing/filing-ui';
import type { AttemptView } from '@/app-layer/usecases/erp/hr/declarations/attempt-support';
import { HashField } from '../../../filings/HashField';
import { HrDialog } from '../../HrDialog';
import { useCommandId } from '../../use-hr-ui';
import { useDeclarationSend, useDeclarationWords } from '../use-declarations';

export function HandoffModal({ attempts, ...dialog }: { attempts: readonly AttemptView[]; blocked: boolean; onDone: () => void; onReread: () => void; onClose: () => void }) {
    const { t } = useDeclarationWords();
    const send = useDeclarationSend();
    const commandIdFor = useCommandId();
    const [hashes, setHashes] = useState<Readonly<Record<string, string>>>({});
    return (
        <HrDialog
            {...dialog}
            id="erp-filing-handoff"
            title={t('erp.declarations.filing.handOff.title')}
            description={t('erp.declarations.filing.handOff.desc')}
            submitLabel={t('erp.filings.attempt.confirm.handOff.confirm')}
            version={null}
            send={() => {
                if (Object.values(hashes).some((h) => h.trim() !== '' && !isSha256(h))) return t('erp.filings.hash.wrong');
                const draft = {
                    attempts: attempts.map((a) => {
                        const signedSha256 = hashes[a.id]?.trim().toLowerCase();
                        return { attemptId: a.id, expectedVersion: a.version, ...(signedSha256 ? { signedSha256 } : {}) };
                    }),
                };
                return send(`${FILING_ATTEMPTS_PATH}/handoff`, { ...draft, commandId: commandIdFor(draft) });
            }}
        >
            {attempts.map((a) => (
                <HashField
                    key={a.id}
                    id={`erp-filing-handoff-${a.service}`}
                    label={t('erp.declarations.filing.handOff.signed', { form: t(`erp.declarations.filing.form.${a.service}`) })}
                    description={t('erp.filings.attempt.hash.signedHint')}
                    value={hashes[a.id] ?? ''}
                    onChange={(value) => setHashes((now) => ({ ...now, [a.id]: value }))}
                />
            ))}
        </HrDialog>
    );
}
