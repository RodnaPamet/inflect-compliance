'use client';

/**
 * Adds a delivery-note template, or writes a new version of one (Inflect
 * Business P10.3b). A new template names itself and its first version; a new
 * version starts from the latest and is written beside it, never over it, so
 * every note already printed keeps the version it was printed from.
 *
 * The definition is checked here with the server's own parser
 * (`definitionOfDraft`), so a problem is named before anything is sent; the
 * server checks it again. A new version names the template's version on
 * screen, and a stale refusal closes the dialog and reads the template again.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { CrmDeliveryNoteTemplateDetail } from '@/app-layer/usecases/crm/delivery-note-templates';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Modal } from '@/components/ui/modal';
import { Switch } from '@/components/ui/switch';
import { Heading } from '@/components/ui/typography';
import { DELIVERY_CLOSING_LINE_MAX, type DeliveryTemplateDefinition } from '@/lib/crm/delivery-note/fields';
import {
    createTemplateBody,
    DELIVERY_TEMPLATE_LABEL_MAX,
    DELIVERY_TEMPLATES_PATH,
    definitionOfDraft,
    deliveryTemplatePath,
    draftOfDefinition,
    emptyDefinitionDraft,
    problemFieldIndex,
    templateVersionBody,
    type DefinitionDraft,
    type ScreenProblem,
    type Wire,
} from '@/lib/crm/delivery-note/screens';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { TemplateFieldsEditor } from './TemplateFieldsEditor';

type DetailWire = Wire<CrmDeliveryNoteTemplateDetail>;

export type TemplateDefinitionTarget =
    | { mode: 'create' }
    | {
          mode: 'version';
          templateId: string;
          templateLabel: string;
          /** The template's version on screen. */
          expectedVersion: number;
          /** The latest version's definition, the new one's starting point. */
          definition: DeliveryTemplateDefinition;
      };

/** The server's refusals that mean the template moved since it was read. */
const STALE_REASONS = new Set(['CRM_STALE_VERSION', 'CRM_DELIVERY_TEMPLATE_RETIRED']);

export function TemplateDefinitionModal({
    target,
    onClose,
    onDone,
    onStale,
}: {
    target: TemplateDefinitionTarget;
    onClose: () => void;
    /** After a save: the sentence to show. */
    onDone: (text: string) => void;
    /** After a stale refusal: the sentence to show. */
    onStale: (text: string) => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const creating = target.mode === 'create';
    const [label, setLabel] = useState('');
    const [draft, setDraft] = useState<DefinitionDraft>(() => (target.mode === 'version' ? draftOfDefinition(target.definition) : emptyDefinitionDraft()));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [problemIndex, setProblemIndex] = useState<number | null>(null);
    const change = (next: Partial<DefinitionDraft>) => setDraft((d) => ({ ...d, ...next }));

    function problemText(problem: ScreenProblem): string {
        const index = problemFieldIndex(problem);
        return t(`crm.deliveryNotes.problem.${problem.reason}` as Parameters<typeof t>[0], { n: index === null ? 0 : index + 1, field: '' });
    }

    async function save() {
        setError(null);
        setProblemIndex(null);
        if (creating && !label.trim()) {
            setError(t('crm.settings.nameRequired'));
            return;
        }
        const built = definitionOfDraft(draft);
        if (!built.ok) {
            setProblemIndex(problemFieldIndex(built.problem));
            setError(problemText(built.problem));
            return;
        }
        setBusy(true);
        const result =
            target.mode === 'create'
                ? await crmSend<DetailWire>(apiUrl(DELIVERY_TEMPLATES_PATH), 'POST', createTemplateBody(label, built.value), t('crm.settings.saveFailed'))
                : await crmSend<DetailWire>(
                      apiUrl(deliveryTemplatePath(target.templateId, 'versions')),
                      'POST',
                      templateVersionBody(target.expectedVersion, built.value),
                      t('crm.settings.saveFailed'),
                  );
        setBusy(false);
        if (result.ok) {
            const { template } = result.body;
            onDone(
                creating
                    ? t('crm.settings.deliveryNotes.added', { name: template.templateLabel })
                    : t('crm.settings.deliveryNotes.versionAdded', { name: template.templateLabel, version: template.latestVersion }),
            );
            return;
        }
        if (result.reason && STALE_REASONS.has(result.reason)) {
            onStale(t('crm.settings.deliveryNotes.stale'));
            return;
        }
        switch (result.reason) {
            case 'CRM_DELIVERY_TEMPLATE_LABEL_TAKEN':
                setError(t('crm.settings.deliveryNotes.labelTaken'));
                return;
            case 'CRM_DELIVERY_TEMPLATES_FULL':
                setError(t('crm.settings.deliveryNotes.full'));
                return;
            case 'CRM_DELIVERY_TEMPLATE_UNCHANGED':
                setError(t('crm.settings.deliveryNotes.unchanged'));
                return;
            default:
                setError(result.message);
        }
    }

    const title = creating ? t('crm.settings.deliveryNotes.addTitle') : t('crm.settings.deliveryNotes.versionTitle', { name: target.templateLabel });
    const description = creating ? t('crm.settings.deliveryNotes.addBody') : t('crm.settings.deliveryNotes.versionBody');
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !busy) onClose();
            }}
            title={title}
            description={description}
            size="xl"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <form
                    className="space-y-section"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void save();
                    }}
                >
                    {creating && (
                        <FormField label={t('crm.settings.deliveryNotes.labelField')} required>
                            <Input
                                id="crm-delivery-template-label"
                                value={label}
                                maxLength={DELIVERY_TEMPLATE_LABEL_MAX}
                                autoComplete="off"
                                disabled={busy}
                                onChange={(e) => setLabel(e.target.value)}
                            />
                        </FormField>
                    )}

                    <section className="space-y-default" aria-labelledby="crm-delivery-template-editor-fields-heading">
                        <div className="space-y-tight">
                            <Heading level={3} id="crm-delivery-template-editor-fields-heading">
                                {t('crm.settings.deliveryNotes.fieldsTitle')}
                            </Heading>
                            <p className="text-sm text-content-muted">{t('crm.settings.deliveryNotes.fieldsEditorIntro')}</p>
                        </div>
                        <TemplateFieldsEditor fields={draft.fields} disabled={busy} problemIndex={problemIndex} onChange={(fields) => change({ fields })} />
                    </section>

                    <section className="space-y-default" aria-labelledby="crm-delivery-template-editor-layout-heading">
                        <div className="space-y-tight">
                            <Heading level={3} id="crm-delivery-template-editor-layout-heading">
                                {t('crm.settings.deliveryNotes.layoutTitle')}
                            </Heading>
                            <p className="text-sm text-content-muted">{t('crm.settings.deliveryNotes.layoutIntro')}</p>
                        </div>
                        <div className="grid gap-default md:grid-cols-2">
                            <FormField label={t('crm.settings.deliveryNotes.closingLineEn')}>
                                <Input
                                    id="crm-delivery-template-closing-en"
                                    value={draft.closingLineEn}
                                    maxLength={DELIVERY_CLOSING_LINE_MAX}
                                    autoComplete="off"
                                    disabled={busy}
                                    onChange={(e) => change({ closingLineEn: e.target.value })}
                                />
                            </FormField>
                            <FormField label={t('crm.settings.deliveryNotes.closingLineBg')}>
                                <Input
                                    id="crm-delivery-template-closing-bg"
                                    value={draft.closingLineBg}
                                    maxLength={DELIVERY_CLOSING_LINE_MAX}
                                    autoComplete="off"
                                    disabled={busy}
                                    onChange={(e) => change({ closingLineBg: e.target.value })}
                                />
                            </FormField>
                        </div>
                        <div className="flex flex-wrap gap-section">
                            <div className="flex items-center gap-compact">
                                <Switch
                                    id="crm-delivery-template-show-warehouse"
                                    checked={draft.showWarehouse}
                                    disabled={busy}
                                    onCheckedChange={(next) => change({ showWarehouse: next })}
                                />
                                <Label htmlFor="crm-delivery-template-show-warehouse">{t('crm.settings.deliveryNotes.showWarehouse')}</Label>
                            </div>
                            <div className="flex items-center gap-compact">
                                <Switch
                                    id="crm-delivery-template-show-lot"
                                    checked={draft.showLot}
                                    disabled={busy}
                                    onCheckedChange={(next) => change({ showLot: next })}
                                />
                                <Label htmlFor="crm-delivery-template-show-lot">{t('crm.settings.deliveryNotes.showLot')}</Label>
                            </div>
                        </div>
                    </section>

                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-delivery-template-editor-error">
                            {error}
                        </p>
                    )}
                </form>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={busy}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={busy} loading={busy} id="crm-delivery-template-save">
                        {creating ? t('crm.settings.deliveryNotes.addSave') : t('crm.settings.deliveryNotes.versionSave')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
