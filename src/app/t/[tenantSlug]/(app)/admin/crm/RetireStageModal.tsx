'use client';

/**
 * Retire an open stage (Inflect Business P04.2c). A retired stage takes no
 * new deals and stays readable in every deal's history. Deals still in it
 * move to the open stage chosen here, each move recorded, in the same
 * change; the choice is offered every time because only the server can say
 * how many deals the stage holds, and it uses the choice only if it holds
 * any. The open stage before it is chosen unless the manager picks another.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import type { PipelineStage } from './pipeline-settings-ui';

export function RetireStageModal({
    open,
    stage,
    destinations,
    defaultDestination,
    onClose,
    onSubmit,
}: {
    open: boolean;
    stage: PipelineStage;
    /** The pipeline's other live open stages. */
    destinations: readonly PipelineStage[];
    defaultDestination: string | null;
    onClose: () => void;
    onSubmit: (moveDealsToStageId: string | null) => Promise<string | null>;
}) {
    const t = useTranslations('modules');
    const [destination, setDestination] = useState<string | null>(defaultDestination);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const options: ComboboxOption[] = useMemo(
        () => destinations.map((s) => ({ value: s.id, label: s.name })),
        [destinations],
    );

    async function retire() {
        setSaving(true);
        setError(null);
        const failure = await onSubmit(destination);
        setSaving(false);
        if (failure) setError(failure);
    }

    const title = t('crm.settings.retireTitle', { name: stage.name });
    const description = t('crm.settings.retireDescription');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('crm.settings.retireDestination')} hint={t('crm.settings.retireDestinationHint')}>
                        <Combobox
                            hideSearch
                            id="crm-retire-destination"
                            options={options}
                            selected={options.find((o) => o.value === destination) ?? null}
                            setSelected={(o) => setDestination(o?.value ?? null)}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-retire-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="destructive" onClick={() => void retire()} disabled={saving} loading={saving} id="crm-retire-confirm">
                        {t('crm.settings.retireConfirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
