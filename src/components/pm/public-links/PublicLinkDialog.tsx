'use client';

/**
 * The dialog of a public link (Islestone module 8.4e): what anyone with the address sees,
 * until when, who made it and when it was last opened, to everybody who reads the project
 * or the page; and, to whoever may (`mayShare`, asked on the server), making one with a
 * last day, putting a new one in its place, and ending it.
 *
 * The address is shown in the moment it is made and never again: the workspace does not
 * keep it. Mounted while it is open, so closing it forgets the address.
 */
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { CopyButton } from '@/components/ui/copy-button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { TextLink } from '@/components/ui/text-link';
import type { PublicLinkData } from '@/lib/pm/public-links/types';
import { formatDate } from '@inflect/ui/lib/format-date';

import type { PublicLinkControl } from './use-public-link';

/** What the link is of: the words differ, the acts do not. */
export type PublicLinkSubjectKind = 'roadmap' | 'page';

export default function PublicLinkDialog({ of, name, control, onClose }: { of: PublicLinkSubjectKind; /** The project's or the page's name. */ name: string; control: PublicLinkControl; onClose: () => void }) {
    const [address, setAddress] = useState<string | null>(null);
    const [ending, setEnding] = useState(false);
    if (address) return <AddressShown address={address} name={name} lastDay={control.link?.lastDay} onClose={onClose} />;
    if (ending) return <EndLink control={control} onClose={onClose} />;
    if (control.mayShare && control.days) return <MakeLink of={of} name={name} control={control} days={control.days} onMade={setAddress} onEnd={() => setEnding(true)} onClose={onClose} />;
    return control.link && <LinkSaid of={of} name={name} link={control.link} onClose={onClose} />;
}

/** What everybody who reads the project or the page may know of its link. */
function Standing({ link }: { link: PublicLinkData }) {
    const tStanding = useTranslations('modules.pm.publicLinks.share');
    return (
        <InlineNotice variant="warning" title={tStanding('standing', { date: formatDate(link.lastDay) })}>
            <p>{link.madeBy ? tStanding('madeBy', { name: link.madeBy, date: formatDate(link.madeAt) }) : tStanding('made', { date: formatDate(link.madeAt) })}</p>
            <p>{link.lastOpenedOn ? tStanding('lastOpened', { date: formatDate(link.lastOpenedOn) }) : tStanding('neverOpened')}</p>
        </InlineNotice>
    );
}

function MakeLink({
    of,
    name,
    control,
    days,
    onMade,
    onEnd,
    onClose,
}: {
    of: PublicLinkSubjectKind;
    name: string;
    control: PublicLinkControl;
    days: NonNullable<PublicLinkControl['days']>;
    onMade: (address: string) => void;
    onEnd: () => void;
    onClose: () => void;
}) {
    const tMake = useTranslations('modules.pm.publicLinks.share');
    const { link } = control;
    const [lastDay, setLastDay] = useState<string | null>(days.suggested);
    /** The form closes itself when it was accepted; what follows then is the address, not the end of the dialog. */
    const made = useRef(false);

    const submit = async (): Promise<string | null> => {
        if (!lastDay) return tMake('lastDayRequired');
        const answer = await control.make(lastDay);
        if ('refusal' in answer) return answer.refusal;
        made.current = true;
        onMade(answer.address);
        return null;
    };

    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && !made.current && onClose()}
            title={tMake('title', { name })}
            description={tMake(`shows.${of}`)}
            submitLabel={link ? tMake('replace') : tMake('make')}
            onSubmit={submit}
        >
            {link && (
                <>
                    <Standing link={link} />
                    <div className="flex flex-wrap items-center justify-between gap-tight">
                        <p className="min-w-0 flex-1 text-sm text-content-muted">{tMake('replaceHint')}</p>
                        <Button type="button" variant="destructive" size="sm" text={tMake('end')} onClick={onEnd} />
                    </div>
                </>
            )}
            <FormField label={tMake('lastDay')} description={tMake('lastDayHint')}>
                <DatePicker
                    id="pm-public-link-last-day"
                    value={parseYMD(lastDay)}
                    onChange={(day) => setLastDay(toYMD(day))}
                    disabledDays={[{ before: dayOf(days.today) }, { after: dayOf(days.latest) }]}
                    formatValue={(day) => formatDate(day)}
                />
            </FormField>
        </SettingsFormModal>
    );
}

/** A day as the calendar's own days are: midnight where the reader is. */
const dayOf = (day: string): Date => new Date(`${day}T00:00:00`);

function EndLink({ control, onClose }: { control: PublicLinkControl; onClose: () => void }) {
    const tEnd = useTranslations('modules.pm.publicLinks.share');
    // The button's words through the catalogue's root, as the destructive-vocabulary guard reads them.
    const tm = useTranslations('modules');
    const toast = useToast();
    const end = async () => {
        const refusal = await control.end();
        if (refusal) toast.error(refusal);
        else toast.success(tEnd('ended'));
    };
    return <ConfirmDialog showModal setShowModal={(open) => !(typeof open === 'function' ? open(true) : open) && onClose()} tone="danger" title={tEnd('endTitle')} description={tEnd('endBody')} confirmLabel={tm('pm.publicLinks.share.end')} onConfirm={end} />;
}

/** The address, this once. */
function AddressShown({ address, name, lastDay, onClose }: { address: string; name: string; lastDay: string | undefined; onClose: () => void }) {
    const tMade = useTranslations('modules.pm.publicLinks.share');
    const title = tMade('madeTitle', { name });
    return (
        <Modal showModal setShowModal={(open) => !(typeof open === 'function' ? open(true) : open) && onClose()} title={title} onClose={onClose}>
            <Modal.Header title={title} description={tMade('addressOnce')} />
            <Modal.Body>
                <div className="space-y-default" data-testid="pm-public-link-address">
                    <div className="flex items-center gap-tight">
                        <code className="min-w-0 flex-1 break-all rounded-md border border-border-subtle bg-bg-subtle p-tight font-mono text-sm">{address}</code>
                        <CopyButton value={address} label={tMade('copy')} successMessage={tMade('copied')} />
                    </div>
                    <TextLink href={address} target="_blank" rel="noopener noreferrer" tone="underline" className="text-sm text-content-emphasis">
                        {tMade('openAddress')}
                    </TextLink>
                    {lastDay && <p className="text-sm text-content-muted">{tMade('standing', { date: formatDate(lastDay) })}</p>}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button type="button" variant="primary" text={tMade('finished')} onClick={onClose} />
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}

/** For whoever may only know of it. */
function LinkSaid({ of, name, link, onClose }: { of: PublicLinkSubjectKind; name: string; link: PublicLinkData; onClose: () => void }) {
    const tSaid = useTranslations('modules.pm.publicLinks.share');
    const title = tSaid('title', { name });
    return (
        <Modal showModal setShowModal={(open) => !(typeof open === 'function' ? open(true) : open) && onClose()} title={title} onClose={onClose}>
            <Modal.Header title={title} description={tSaid(`shows.${of}`)} />
            <Modal.Body>
                <div className="space-y-default">
                    <Standing link={link} />
                    <p className="text-sm text-content-muted">{tSaid('whoMayEnd')}</p>
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button type="button" variant="secondary" text={tSaid('close')} onClick={onClose} />
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
