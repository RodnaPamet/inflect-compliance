'use client';

/**
 * The identity decision on one flagged row (Inflect Business P03.3c): a new
 * record, one of the suggested records, the same as the earlier row of the
 * file it was flagged against, or not imported at all. The server records
 * who decided and when, and refuses a record that was not suggested or that
 * the caller cannot see.
 */
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { useToast } from '@/components/ui/hooks';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../../_shared/crm-ui';
import { useCrmT } from '../../_shared/use-crm-ui';
import { EXPLAINED_MATCH_BASES, rowNameOf, type CrmImportDetail, type CrmImportRowItem } from '../import-ui';

/** A choice's value: `create`, `skip`, `merge:<record id>` or `same:<line>`. */
function bodyOf(choice: string): Record<string, unknown> | null {
    if (choice === 'create') return { decision: 'CREATE' };
    if (choice === 'skip') return { decision: 'SKIP' };
    if (choice.startsWith('merge:')) return { decision: 'MERGE', targetId: choice.slice('merge:'.length) };
    if (choice.startsWith('same:')) return { decision: 'SAME_AS_LINE', lineNumber: Number(choice.slice('same:'.length)) };
    return null;
}

export function ImportDecisionModal({
    batch,
    row,
    onClose,
    onDone,
}: {
    batch: CrmImportDetail;
    row: CrmImportRowItem;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [choice, setChoice] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const options: ComboboxOption[] = useMemo(
        () => [
            ...row.suggestions.map((s) => ({ value: `merge:${s.id}`, label: t('crm.imports.decision.choiceMerge', { name: s.name }) })),
            ...(row.sameAsLine !== null
                ? [{ value: `same:${row.sameAsLine}`, label: t('crm.imports.decision.choiceSameAs', { line: row.sameAsLine }) }]
                : []),
            { value: 'create', label: t('crm.imports.decision.choiceCreate') },
            { value: 'skip', label: t('crm.imports.decision.choiceSkip') },
        ],
        [row.suggestions, row.sameAsLine, t],
    );
    const basis = (EXPLAINED_MATCH_BASES as readonly string[]).includes(row.matchBasis ?? '') ? row.matchBasis : null;
    const name = rowNameOf(batch.kind, row.cells, batch.mapping) ?? t('crm.imports.rows.untitled');

    async function save() {
        const body = choice ? bodyOf(choice) : null;
        if (!body) {
            setError(t('crm.imports.decision.needChoice'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend(
            apiUrl(`/crm/imports/${batch.id}/rows/${row.id}/decision`),
            'PUT',
            body,
            t('crm.imports.decision.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        toast.success(t('crm.imports.decision.saved'));
        onDone();
    }

    const title = t('crm.imports.decision.title', { line: row.lineNumber });
    const description = t('crm.imports.decision.description');
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <p className="break-words text-sm font-medium text-content-default" id="crm-import-decision-row">
                        {name}
                    </p>
                    {basis && (
                        <InlineNotice variant="info" id="crm-import-decision-basis">
                            <span className="font-medium">{t('crm.imports.decision.basisLabel')}: </span>
                            {t(`crm.imports.decision.basis.${basis}`)}
                        </InlineNotice>
                    )}
                    <FormField label={t('crm.imports.decision.choiceLabel')} required>
                        <Combobox
                            hideSearch={options.length <= 8}
                            id="crm-import-decision-choice"
                            options={options}
                            selected={options.find((o) => o.value === choice) ?? null}
                            setSelected={(o) => setChoice(o?.value ?? null)}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-import-decision-error">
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
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id="crm-import-decision-save">
                        {t('crm.imports.decision.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
