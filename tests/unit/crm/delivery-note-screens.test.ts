/**
 * The delivery-note screens' pure helpers (Inflect Business P10.3b): a field
 * key made from its label, a template draft checked by the server's own
 * parser, a note's body built and checked as the server checks it, the
 * problem a refusal names, and the paths and bodies the screens send.
 */
import { readFileSync } from 'fs';
import path from 'path';
import {
    createTemplateBody,
    definitionOfDraft,
    deliveryNoteBody,
    deliveryTemplatePath,
    deliveryTemplatePreviewPath,
    draftOfDefinition,
    emptyDefinitionDraft,
    fulfilmentListPath,
    fulfilmentListQuery,
    initialDeliveryNoteDraft,
    keyOfLabel,
    newDeliveryNoteCommandId,
    newFieldDraft,
    problemFieldIndex,
    problemValueKey,
    shortChecksum,
    templateChangeBody,
    templateVersionBody,
    type DeliveryTemplateChoiceLike,
} from '@/lib/crm/delivery-note/screens';
import type { DeliveryTemplateDefinition } from '@/lib/crm/delivery-note/fields';
import en from '../../../messages/en.json';
import bg from '../../../messages/bg.json';

const DEFINITION: DeliveryTemplateDefinition = {
    fields: [
        { key: 'received_by', kind: 'TEXT', required: true, labelEn: 'Received by', labelBg: 'Получил', maxLength: 60 },
        { key: 'pallets', kind: 'NUMBER', required: false, labelEn: 'Pallets', labelBg: 'Палети' },
        { key: 'handover', kind: 'CHOICE', required: false, labelEn: 'Handover', labelBg: 'Предаване', choices: [{ value: 'door', labelEn: 'At the door', labelBg: 'До врата' }] },
    ],
    closingLineEn: 'Thank you.',
    closingLineBg: 'Благодарим.',
    showWarehouse: true,
    showLot: false,
};
const TEMPLATE: DeliveryTemplateChoiceLike = { id: 'tpl-1', latestVersion: 3, definition: DEFINITION };

describe('a field key from its label', () => {
    it('is lowercase Latin, digits and _, starting with a letter', () => {
        expect(keyOfLabel('Received by', 'field_1')).toBe('received_by');
        expect(keyOfLabel('  2nd Driver’s name ', 'field_1')).toBe('nd_driver_s_name');
        expect(keyOfLabel('Café No.', 'field_1')).toBe('cafe_no');
    });

    it('falls back where the label has no Latin letter, never guessing from another alphabet', () => {
        expect(keyOfLabel('Получил', 'field_2')).toBe('field_2');
        expect(keyOfLabel('123', 'field_3')).toBe('field_3');
    });

    it('is cut to the longest key, never ending in _', () => {
        const key = keyOfLabel('a'.repeat(39) + ' b', 'f');
        expect(key).toBe('a'.repeat(39));
        expect(key.length).toBeLessThanOrEqual(40);
    });
});

describe('a template draft', () => {
    it('makes blank keys and choice values from the English labels and reads a length', () => {
        const draft = emptyDefinitionDraft();
        draft.fields = [
            { ...newFieldDraft(), labelEn: 'Received by', labelBg: 'Получил', required: true, maxLength: '60' },
            { ...newFieldDraft(), kind: 'CHOICE', labelEn: 'Handover', labelBg: 'Предаване', choices: [{ value: '', labelEn: 'At the door', labelBg: 'До врата' }] },
        ];
        draft.closingLineEn = '  Thank you. ';
        const built = definitionOfDraft(draft);
        expect(built.ok).toBe(true);
        if (!built.ok) return;
        expect(built.value.fields.map((f) => f.key)).toEqual(['received_by', 'handover']);
        expect(built.value.fields[0].maxLength).toBe(60);
        expect(built.value.fields[1].maxLength).toBeUndefined();
        expect(built.value.fields[1].choices).toEqual([{ value: 'at_the_door', labelEn: 'At the door', labelBg: 'До врата' }]);
        expect(built.value.closingLineEn).toBe('Thank you.');
        expect(built.value.closingLineBg).toBeNull();
    });

    it('names the field a refusal is about', () => {
        const draft = emptyDefinitionDraft();
        draft.fields = [{ ...newFieldDraft(), labelEn: 'Driver', labelBg: 'Шофьор' }, { ...newFieldDraft(), labelEn: 'Seal', labelBg: '' }];
        const built = definitionOfDraft(draft);
        expect(built.ok).toBe(false);
        if (built.ok) return;
        expect(built.problem.reason).toBe('CRM_DELIVERY_TEMPLATE_LABEL');
        expect(problemFieldIndex(built.problem)).toBe(1);
    });

    it('two fields with one key are refused', () => {
        const draft = emptyDefinitionDraft();
        draft.fields = [
            { ...newFieldDraft(), labelEn: 'Seal', labelBg: 'Пломба' },
            { ...newFieldDraft(), labelEn: 'Seal', labelBg: 'Пломба 2' },
        ];
        const built = definitionOfDraft(draft);
        expect(built.ok).toBe(false);
        if (!built.ok) expect(built.problem).toEqual({ field: 'fields.1.key', reason: 'CRM_DELIVERY_TEMPLATE_FIELD_KEY' });
    });

    it('a version starts from the latest definition, unchanged when nothing is edited', () => {
        const built = definitionOfDraft(draftOfDefinition(DEFINITION));
        expect(built).toEqual({ ok: true, value: DEFINITION });
    });
});

describe('a note body', () => {
    it('chooses the only offered template and the person’s language', () => {
        expect(initialDeliveryNoteDraft([TEMPLATE], 'bg')).toEqual({ templateId: 'tpl-1', locale: 'bg', deliverToAddress: '', values: {} });
        expect(initialDeliveryNoteDraft([TEMPLATE, { ...TEMPLATE, id: 'tpl-2' }], 'de').templateId).toBeNull();
        expect(initialDeliveryNoteDraft([], 'de').locale).toBe('en');
    });

    it('names the version on screen, leaves the address out when none is typed and keeps the command id for an issue only', () => {
        const draft = { templateId: 'tpl-1', locale: 'en' as const, deliverToAddress: '  ', values: { received_by: ' Ana  Petrova ', pallets: '' } };
        expect(deliveryNoteBody(draft, [TEMPLATE])).toEqual({
            ok: true,
            body: { templateId: 'tpl-1', templateVersion: 3, locale: 'en', fieldValues: { received_by: 'Ana Petrova' } },
        });
        const issued = deliveryNoteBody({ ...draft, deliverToAddress: '1 Main St\nSofia' }, [TEMPLATE], 'delivery-note-1');
        expect(issued.ok && issued.body).toEqual({
            templateId: 'tpl-1',
            templateVersion: 3,
            locale: 'en',
            deliverToAddress: '1 Main St Sofia',
            fieldValues: { received_by: 'Ana Petrova' },
            commandId: 'delivery-note-1',
        });
    });

    it('refuses as the server does, naming the field', () => {
        const draft = { templateId: 'tpl-1', locale: 'en' as const, deliverToAddress: '', values: {} as Record<string, string> };
        expect(deliveryNoteBody({ ...draft, templateId: null }, [TEMPLATE])).toEqual({ ok: false, problem: { field: 'templateId', reason: 'CRM_DELIVERY_TEMPLATE_REQUIRED' } });
        const missing = deliveryNoteBody(draft, [TEMPLATE]);
        expect(missing).toEqual({ ok: false, problem: { field: 'fieldValues.received_by', reason: 'CRM_DELIVERY_FIELD_REQUIRED' } });
        if (!missing.ok) expect(problemValueKey(missing.problem)).toBe('received_by');
        const bad = deliveryNoteBody({ ...draft, values: { received_by: 'Ana', pallets: 'two', handover: 'roof' } }, [TEMPLATE]);
        expect(bad).toEqual({ ok: false, problem: { field: 'fieldValues.pallets', reason: 'CRM_DELIVERY_FIELD_INVALID' } });
        // A value for a field the template no longer has is dropped, never sent.
        const dropped = deliveryNoteBody({ ...draft, values: { received_by: 'Ana', gone: 'x' } }, [TEMPLATE]);
        expect(dropped.ok && dropped.body.fieldValues).toEqual({ received_by: 'Ana' });
    });

    it('a problem naming the whole template or the address names no field', () => {
        expect(problemFieldIndex({ field: 'fields', reason: 'CRM_DELIVERY_TEMPLATE_FIELDS' })).toBeNull();
        expect(problemValueKey({ field: 'deliverToAddress', reason: 'CRM_DELIVERY_NOTE_ADDRESS' })).toBeNull();
    });

    it('one command id per opening', () => {
        const a = newDeliveryNoteCommandId();
        expect(a.startsWith('delivery-note-')).toBe(true);
        expect(newDeliveryNoteCommandId()).not.toBe(a);
    });
});

describe('paths and bodies', () => {
    it('fulfilment reads a confirmed status only, and pages', () => {
        expect(fulfilmentListQuery({ status: 'FULFILLED' })).toEqual({ status: 'FULFILLED' });
        expect(fulfilmentListQuery({ status: 'DRAFT' })).toEqual({});
        expect(fulfilmentListPath({ status: 'CONFIRMED' }, 'c 1')).toBe('/crm/fulfilment/orders?status=CONFIRMED&limit=50&cursor=c+1');
    });

    it('a template, its versions and a sample of one version', () => {
        expect(deliveryTemplatePath('t/1')).toBe('/admin/crm/delivery-note-templates/t%2F1');
        expect(deliveryTemplatePath('t1', 'versions')).toBe('/admin/crm/delivery-note-templates/t1/versions');
        expect(deliveryTemplatePreviewPath('t1', 'bg', 2)).toBe('/admin/crm/delivery-note-templates/t1/preview?locale=bg&version=2');
        expect(deliveryTemplatePreviewPath('t1', 'en')).toBe('/admin/crm/delivery-note-templates/t1/preview?locale=en');
    });

    it('names the template version on screen', () => {
        expect(createTemplateBody('  Standard ', DEFINITION)).toEqual({ templateLabel: 'Standard', definition: DEFINITION });
        expect(templateVersionBody(4, DEFINITION)).toEqual({ expectedVersion: 4, definition: DEFINITION });
        expect(templateChangeBody(4, { templateLabel: ' Courier ' })).toEqual({ expectedVersion: 4, templateLabel: 'Courier' });
        expect(templateChangeBody(5, { retired: true })).toEqual({ expectedVersion: 5, retired: true });
    });

    it('shows twelve characters of a checksum', () => {
        expect(shortChecksum('a'.repeat(64))).toBe('a'.repeat(12));
    });
});

describe('every refusal a form can show is worded', () => {
    const fieldsSource = readFileSync(path.join(process.cwd(), 'src/lib/crm/delivery-note/fields.ts'), 'utf8');
    const parserReasons = [...fieldsSource.matchAll(/fail\('(CRM_DELIVERY_[A-Z_]+)'/g)].map((m) => m[1]);
    const screenReasons = ['CRM_DELIVERY_TEMPLATE_REQUIRED', 'CRM_DELIVERY_NOTE_ADDRESS', 'CRM_DELIVERY_ADDRESS_REQUIRED'];

    it.each([
        ['en', en],
        ['bg', bg],
    ])('in %s', (_locale, catalogue) => {
        const problems = (catalogue as { modules: { crm: { deliveryNotes: { problem: Record<string, string> } } } }).modules.crm.deliveryNotes.problem;
        expect(parserReasons.length).toBeGreaterThan(5);
        for (const reason of new Set([...parserReasons, ...screenReasons])) expect(typeof problems[reason]).toBe('string');
    });
});
