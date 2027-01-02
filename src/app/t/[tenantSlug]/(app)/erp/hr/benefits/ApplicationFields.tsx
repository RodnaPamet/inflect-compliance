'use client';

/** What an application for a benefit says: each list offers only what НОИ takes together. */
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { applicationAsks, EMPTY_CHILD, fitApplication, hasEgn, type ApplicationDraft, type ChildDraft, type FormChoice } from '@/lib/erp/benefits/benefits-ui';
import { APPLICATION_FORMS } from '@/lib/erp/benefits/contract';
import { CAPACITY_WORDS, LEAVE_WORDS } from '@/lib/erp/benefits/noi-words';
import { DayField } from '../DayField';
import { useHrT } from '../use-hr-ui';
import { PAIR } from './DocumentFields';
import { Choice, TextField } from './fields';
import { useNoiWords } from './use-noi-words';

/** НОИ's file takes one certificate for the children born together. */
const MAX_CHILDREN = 10;

export function ApplicationFields({ draft, set }: { draft: ApplicationDraft; set: (part: Partial<ApplicationDraft>) => void }) {
    const t = useHrT();
    const words = useNoiWords();
    const asks = applicationAsks(draft);
    const fit = (part: Partial<ApplicationDraft>) => set(fitApplication({ ...draft, ...part }));
    return (
        <>
            <Choice
                id="benefit-doc-form"
                label={t('erp.benefits.field.form')}
                required
                options={[...APPLICATION_FORMS, 'OTHER' as const].map((f) => ({ value: f, label: t(`erp.benefits.form.${f}`) }))}
                value={draft.form}
                onChange={(v) => fit({ form: v as FormChoice })}
                placeholder={t('erp.benefits.choose')}
            />
            {draft.form === 'OTHER' && (
                <InlineNotice variant="warning" id="benefit-doc-form-refused">
                    {t('erp.benefits.refusedForm')}
                </InlineNotice>
            )}
            {asks.capacities.length > 0 && (
                <Choice
                    id="benefit-doc-capacity"
                    label={t('erp.benefits.field.capacity')}
                    required
                    options={asks.capacities.map((c) => ({ value: String(c), label: words(CAPACITY_WORDS[c]) }))}
                    value={draft.capacity}
                    onChange={(capacity) => fit({ capacity })}
                    placeholder={t('erp.benefits.choose')}
                />
            )}
            {asks.leaveReasons.length > 0 && (
                <Choice
                    id="benefit-doc-leave-reason"
                    label={t('erp.benefits.field.leaveReason')}
                    required
                    options={asks.leaveReasons.map((r) => ({ value: String(r), label: words(LEAVE_WORDS[r]) }))}
                    value={draft.leaveReason}
                    onChange={(leaveReason) => set({ leaveReason })}
                    placeholder={t('erp.benefits.choose')}
                    description={t('erp.benefits.hint.leaveReason')}
                />
            )}
            <div className={PAIR}>
                <DayField id="benefit-doc-from" label={t('erp.benefits.field.leaveFrom')} required value={draft.leaveFrom} onChange={(leaveFrom) => set({ leaveFrom })} description={t('erp.benefits.hint.benefitFrom')} />
                <DayField id="benefit-doc-to" label={t('erp.benefits.field.leaveTo')} required value={draft.leaveTo} onChange={(leaveTo) => set({ leaveTo })} />
                {asks.order && (
                    <>
                        <TextField id="benefit-doc-order" label={t('erp.benefits.field.orderNumber')} required value={draft.orderNumber} onChange={(orderNumber) => set({ orderNumber })} maxLength={15} />
                        <DayField id="benefit-doc-order-day" label={t('erp.benefits.field.orderSignedOn')} required value={draft.orderSignedOn} onChange={(orderSignedOn) => set({ orderSignedOn })} />
                    </>
                )}
                {asks.discharge && (
                    <DayField id="benefit-doc-discharged" label={t('erp.benefits.field.dischargedOn')} required value={draft.dischargedOn} onChange={(dischargedOn) => set({ dischargedOn })} />
                )}
            </div>
            {asks.adoption && (
                <div className={PAIR}>
                    <DayField id="benefit-doc-handed" label={t('erp.benefits.field.handedOverOn')} required={asks.adoptionRequired} value={draft.handedOverOn} onChange={(handedOverOn) => set({ handedOverOn })} description={asks.adoptionRequired ? undefined : t('erp.benefits.hint.adoption')} />
                    <DayField id="benefit-doc-court" label={t('erp.benefits.field.courtOn')} required={asks.adoptionRequired} value={draft.courtOn} onChange={(courtOn) => set({ courtOn })} />
                </div>
            )}
            {draft.children.map((child, i) => (
                <ChildFields
                    key={i}
                    at={i}
                    child={child}
                    alone={draft.children.length === 1}
                    birthPaper={asks.birthPaper}
                    set={(part) => set({ children: draft.children.map((c, j) => (j === i ? { ...c, ...part } : c)) })}
                    onRemove={() => set({ children: draft.children.filter((_c, j) => j !== i) })}
                />
            ))}
            {draft.children.length < MAX_CHILDREN && (
                <div>
                    <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => set({ children: [...draft.children, { ...EMPTY_CHILD, bornOn: draft.children[0]?.bornOn ?? '' }] })} id="benefit-doc-add-child">
                        {t('erp.benefits.child.add')}
                    </Button>
                </div>
            )}
            <TextField id="benefit-doc-log" label={t('erp.benefits.field.logNumber')} required value={draft.logNumber} onChange={(logNumber) => set({ logNumber })} description={t('erp.benefits.hint.logNumber')} maxLength={15} />
        </>
    );
}

function ChildFields({ at, child, alone, birthPaper, set, onRemove }: {
    at: number;
    child: ChildDraft;
    alone: boolean;
    birthPaper: boolean;
    set: (part: Partial<ChildDraft>) => void;
    onRemove: () => void;
}) {
    const t = useHrT();
    const id = (name: string) => `benefit-doc-child-${at}-${name}`;
    const title = alone ? t('erp.benefits.child.title') : t('erp.benefits.child.numbered', { number: at + 1 });
    return (
        <div role="group" aria-labelledby={id('title')} className="space-y-default border-t border-border-subtle pt-default">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <p id={id('title')} className="text-sm font-medium text-content-emphasis">{title}</p>
                {!alone && (
                    <Button variant="ghost" size="sm" onClick={onRemove} aria-label={t('erp.benefits.child.removeAria', { number: at + 1 })}>
                        {t('erp.benefits.child.remove')}
                    </Button>
                )}
            </div>
            <div className={PAIR}>
                <TextField id={id('name')} label={t('erp.benefits.field.childName')} required value={child.name} onChange={(name) => set({ name })} maxLength={84} />
                <DayField id={id('born')} label={t('erp.benefits.field.childBornOn')} required value={child.bornOn} onChange={(bornOn) => set({ bornOn })} />
                <TextField id={id('number')} label={t('erp.benefits.field.childIdentifier')} value={child.identifier} onChange={(identifier) => set({ identifier })} description={t('erp.benefits.hint.childIdentifier')} maxLength={10} inputMode="numeric" />
            </div>
            {!hasEgn(child) && (
                <>
                    <p className="text-sm text-content-muted">{t(birthPaper ? 'erp.benefits.child.paperNeeded' : 'erp.benefits.child.paperLater')}</p>
                    <div className={PAIR}>
                        <TextField id={id('paper')} label={t('erp.benefits.field.birthCertificate')} required={birthPaper} value={child.certificate} onChange={(certificate) => set({ certificate })} maxLength={15} />
                        <DayField id={id('paper-day')} label={t('erp.benefits.field.birthCertificateOn')} required={birthPaper} value={child.certificateOn} onChange={(certificateOn) => set({ certificateOn })} />
                        <TextField id={id('mother')} label={t('erp.benefits.field.motherName')} value={child.motherName} onChange={(motherName) => set({ motherName })} maxLength={84} />
                        <TextField id={id('mother-id')} label={t('erp.benefits.field.motherIdentifier')} value={child.motherId} onChange={(motherId) => set({ motherId })} maxLength={10} inputMode="numeric" />
                        <TextField id={id('father')} label={t('erp.benefits.field.fatherName')} value={child.fatherName} onChange={(fatherName) => set({ fatherName })} maxLength={84} />
                        <TextField id={id('father-id')} label={t('erp.benefits.field.fatherIdentifier')} value={child.fatherId} onChange={(fatherId) => set({ fatherId })} maxLength={10} inputMode="numeric" />
                    </div>
                </>
            )}
        </div>
    );
}
