'use client';

/**
 * Puts the publication package together (Inflect Business P18.3): the
 * decision that adopted the statements, what gives the person who files the
 * right to act, and each part of the annual report kept outside Inflect.
 * Nothing is sent to the registry from here.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { AttachedComponent } from '@/lib/erp/statements/profile';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { statementSha, statementsRoot, type StatementSetWire } from '@/lib/erp/statements/statements-ui';
import { DayField, isPaper, NO_PAPER, PaperFields, type Paper } from '../fields';
import { StatementFormModal } from '../StatementFormModal';
import { useStatementSend } from '../use-statement-send';
import { sofiaDayOf } from './set-ui';

const evidence = (paper: Paper) => ({ evidenceReference: paper.ref.trim(), sha256: statementSha(paper.sha) });

export function PublicationModal({
    set,
    attached,
    today,
    onClose,
    onDone,
    onStale,
    onReread,
}: {
    set: StatementSetWire;
    /** The parts the reporting profile includes and Inflect does not make. */
    attached: readonly AttachedComponent[];
    today: string;
    onClose: () => void;
    onDone: (message: string) => void;
    onStale: () => void;
    onReread: () => void;
}) {
    const t = useTranslations('modules.erp.financialStatements');
    const [commandId] = useState(() => newErpCommandId('publication'));
    const [adoptedOn, setAdoptedOn] = useState('');
    const [adoption, setAdoption] = useState(NO_PAPER);
    const [representative, setRepresentative] = useState(NO_PAPER);
    const [parts, setParts] = useState<Partial<Record<AttachedComponent, Paper>>>({});
    const { saving, error, send } = useStatementSend({ onStale, onReread });
    const partOf = (component: AttachedComponent) => parts[component] ?? NO_PAPER;
    const ready = adoptedOn !== '' && isPaper(adoption) && isPaper(representative) && attached.every((c) => isPaper(partOf(c)));
    const confirm = async () => {
        const answer = await send(`${statementsRoot(set.bookId)}/publications`, {
            commandId,
            setId: set.id,
            adoption: { ...evidence(adoption), adoptedOn },
            representative: evidence(representative),
            attachments: attached.map((component) => ({ component, ...evidence(partOf(component)) })),
        });
        if (answer) onDone(t('publication.prepared'));
    };
    return (
        <StatementFormModal
            id="erp-statement-publication-form"
            title={t('publication.formTitle', { year: String(set.fiscalYear) })}
            description={t('publication.formDesc')}
            confirmLabel={t('publication.confirm')}
            disabled={!ready}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={confirm}
        >
            <DayField id="erp-statement-adopted-on" label={t('publication.adoptedOn')} description={t('publication.adoptedOnDesc')} value={adoptedOn} onChange={setAdoptedOn} from={sofiaDayOf(set.createdAt)} to={today} />
            <PaperFields id="erp-statement-adoption" title={t('publication.adoption')} value={adoption} onChange={setAdoption} />
            <PaperFields id="erp-statement-representative" title={t('publication.representative')} value={representative} onChange={setRepresentative} />
            {attached.map((component) => (
                <PaperFields
                    key={component}
                    id={`erp-statement-part-${component}`}
                    title={t(`component.${component}`)}
                    value={partOf(component)}
                    onChange={(paper) => setParts((had) => ({ ...had, [component]: paper }))}
                />
            ))}
        </StatementFormModal>
    );
}
