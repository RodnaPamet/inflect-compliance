'use client';

/**
 * A delivery-note template's custom fields, as a sales manager edits them
 * (Inflect Business P10.3b): each field's English and Bulgarian label, its
 * kind, whether it must be filled, a text field's length and a choice field's
 * values. A field keeps the key it was saved with, so the values a note was
 * printed with stay readable; a new field takes its key from its English
 * label when saved. At most `DELIVERY_FIELDS_MAX` fields and
 * `DELIVERY_FIELD_CHOICES_MAX` choices each, the server's own bounds.
 */
import { useTranslations } from 'next-intl';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Switch } from '@/components/ui/switch';
import {
    DELIVERY_FIELD_CHOICES_MAX,
    DELIVERY_FIELD_KINDS,
    DELIVERY_FIELD_LABEL_MAX,
    DELIVERY_FIELDS_MAX,
    type DeliveryFieldKind,
} from '@/lib/crm/delivery-note/fields';
import { newChoiceDraft, newFieldDraft, type ChoiceDraft, type FieldDraft } from '@/lib/crm/delivery-note/screens';

export function TemplateFieldsEditor({
    fields,
    disabled,
    problemIndex,
    onChange,
}: {
    fields: FieldDraft[];
    disabled: boolean;
    /** The field a refusal names, marked. */
    problemIndex: number | null;
    onChange: (fields: FieldDraft[]) => void;
}) {
    const t = useTranslations('modules');
    const setField = (index: number, change: Partial<FieldDraft>) => onChange(fields.map((f, i) => (i === index ? { ...f, ...change } : f)));
    const setChoice = (index: number, ci: number, change: Partial<ChoiceDraft>) =>
        setField(index, { choices: fields[index].choices.map((c, j) => (j === ci ? { ...c, ...change } : c)) });

    return (
        <div className="space-y-default">
            {fields.length === 0 ? (
                <p className="text-sm text-content-muted" id="crm-delivery-template-editor-no-fields">
                    {t('crm.settings.deliveryNotes.noFieldsHint')}
                </p>
            ) : (
                <ol className="space-y-default" id="crm-delivery-template-editor-fields">
                    {fields.map((field, index) => {
                        const n = index + 1;
                        const at = `crm-delivery-template-field-${index}`;
                        return (
                            <ShadedRow
                                as="li"
                                key={index}
                                className={`space-y-default ${problemIndex === index ? 'ring-1 ring-border-error' : ''}`}
                                id={at}
                            >
                                <div className="flex flex-wrap items-center justify-between gap-compact">
                                    <span className="text-sm font-semibold text-content-default">{t('crm.settings.deliveryNotes.fieldNumber', { n })}</span>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        icon={<Trash2 />}
                                        aria-label={t('crm.settings.deliveryNotes.removeField', { n })}
                                        disabled={disabled}
                                        onClick={() => onChange(fields.filter((_, i) => i !== index))}
                                        id={`${at}-remove`}
                                    />
                                </div>
                                <div className="grid gap-default md:grid-cols-2">
                                    <FormField label={t('crm.settings.deliveryNotes.labelEn')} required>
                                        <Input
                                            id={`${at}-label-en`}
                                            value={field.labelEn}
                                            maxLength={DELIVERY_FIELD_LABEL_MAX}
                                            autoComplete="off"
                                            disabled={disabled}
                                            onChange={(e) => setField(index, { labelEn: e.target.value })}
                                        />
                                    </FormField>
                                    <FormField label={t('crm.settings.deliveryNotes.labelBg')} required>
                                        <Input
                                            id={`${at}-label-bg`}
                                            value={field.labelBg}
                                            maxLength={DELIVERY_FIELD_LABEL_MAX}
                                            autoComplete="off"
                                            disabled={disabled}
                                            onChange={(e) => setField(index, { labelBg: e.target.value })}
                                        />
                                    </FormField>
                                </div>
                                <FormField label={t('crm.settings.deliveryNotes.kindField')}>
                                    <RadioGroup
                                        value={field.kind}
                                        onValueChange={(v) => {
                                            const kind = (DELIVERY_FIELD_KINDS as readonly string[]).includes(v) ? (v as DeliveryFieldKind) : 'TEXT';
                                            setField(index, { kind, choices: kind === 'CHOICE' && field.choices.length === 0 ? [newChoiceDraft()] : field.choices });
                                        }}
                                        className="flex flex-wrap gap-default"
                                        id={`${at}-kind`}
                                        disabled={disabled}
                                    >
                                        {DELIVERY_FIELD_KINDS.map((kind) => (
                                            <label key={kind} className="flex cursor-pointer items-center gap-compact text-sm">
                                                <RadioGroupItem value={kind} id={`${at}-kind-${kind.toLowerCase()}`} />
                                                <span>{t(`crm.settings.deliveryNotes.kind.${kind}` as Parameters<typeof t>[0])}</span>
                                            </label>
                                        ))}
                                    </RadioGroup>
                                </FormField>
                                <div className="flex items-center gap-compact">
                                    <Switch
                                        id={`${at}-required`}
                                        checked={field.required}
                                        disabled={disabled}
                                        onCheckedChange={(next) => setField(index, { required: next })}
                                    />
                                    <Label htmlFor={`${at}-required`}>{t('crm.settings.deliveryNotes.requiredField')}</Label>
                                </div>
                                {field.kind === 'TEXT' && (
                                    <FormField label={t('crm.settings.deliveryNotes.maxLength')} description={t('crm.settings.deliveryNotes.maxLengthHint')}>
                                        <Input
                                            id={`${at}-max-length`}
                                            className="w-24"
                                            inputMode="numeric"
                                            value={field.maxLength}
                                            maxLength={3}
                                            disabled={disabled}
                                            onChange={(e) => setField(index, { maxLength: e.target.value })}
                                        />
                                    </FormField>
                                )}
                                {field.kind === 'CHOICE' && (
                                    <div className="space-y-compact" id={`${at}-choices`}>
                                        <span className="block text-sm text-content-muted">{t('crm.settings.deliveryNotes.choicesHint')}</span>
                                        {field.choices.map((choice, ci) => (
                                            <div key={ci} className="flex flex-wrap items-end gap-compact">
                                                <Input
                                                    id={`${at}-choice-${ci}-en`}
                                                    className="min-w-0 flex-1"
                                                    aria-label={t('crm.settings.deliveryNotes.choiceEn', { n: ci + 1 })}
                                                    placeholder={t('crm.settings.deliveryNotes.labelEn')}
                                                    value={choice.labelEn}
                                                    maxLength={DELIVERY_FIELD_LABEL_MAX}
                                                    autoComplete="off"
                                                    disabled={disabled}
                                                    onChange={(e) => setChoice(index, ci, { labelEn: e.target.value })}
                                                />
                                                <Input
                                                    id={`${at}-choice-${ci}-bg`}
                                                    className="min-w-0 flex-1"
                                                    aria-label={t('crm.settings.deliveryNotes.choiceBg', { n: ci + 1 })}
                                                    placeholder={t('crm.settings.deliveryNotes.labelBg')}
                                                    value={choice.labelBg}
                                                    maxLength={DELIVERY_FIELD_LABEL_MAX}
                                                    autoComplete="off"
                                                    disabled={disabled}
                                                    onChange={(e) => setChoice(index, ci, { labelBg: e.target.value })}
                                                />
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    icon={<Trash2 />}
                                                    aria-label={t('crm.settings.deliveryNotes.removeChoice', { n: ci + 1 })}
                                                    disabled={disabled || field.choices.length <= 1}
                                                    onClick={() => setField(index, { choices: field.choices.filter((_, j) => j !== ci) })}
                                                    id={`${at}-choice-${ci}-remove`}
                                                />
                                            </div>
                                        ))}
                                        {field.choices.length < DELIVERY_FIELD_CHOICES_MAX && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                icon={<Plus />}
                                                disabled={disabled}
                                                onClick={() => setField(index, { choices: [...field.choices, newChoiceDraft()] })}
                                                id={`${at}-choice-add`}
                                            >
                                                {t('crm.settings.deliveryNotes.addChoice')}
                                            </Button>
                                        )}
                                    </div>
                                )}
                            </ShadedRow>
                        );
                    })}
                </ol>
            )}
            {fields.length < DELIVERY_FIELDS_MAX && (
                <Button
                    variant="secondary"
                    size="sm"
                    icon={<Plus />}
                    disabled={disabled}
                    onClick={() => onChange([...fields, newFieldDraft()])}
                    id="crm-delivery-template-field-add"
                >
                    {t('crm.settings.deliveryNotes.addField')}
                </Button>
            )}
        </div>
    );
}
