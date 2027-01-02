'use client';

/**
 * НАП's file of one prepared record (Inflect Business P32.2): what it still
 * needs and where that is recorded, why it cannot be written, and the files
 * written so far. A file is never proof that the register took anything: that
 * is the protocol, recorded on the record itself.
 */
import type { ReactNode } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import { DETAIL_FIELDS, type OfficialFileView } from '@/lib/erp/official/official-ui';
import type { SubmissionStatus } from '@/lib/erp/hr/submissions';
import type { RegisterFileState } from '@/lib/erp/hr/wire';
import { OfficialFiles } from '../OfficialFiles';
import { useHrT } from '../use-hr-ui';

/** The elements of the file, by their names in it: the labels of `erp.registerFile.element`. */
const ELEMENTS = [
    'eik', 'egn', 'egntype', 'firstname', 'secondname', 'thirdname', 'contractdate', 'contracttype', 'begindate', 'termdate', 'changedate', 'entrydate', 'salary',
    'codenkpd', 'codekid', 'codeekatte', 'codehours', 'workinghours', 'vacationdays', 'usedvacation', 'enddate', 'endreason', 'compensation222', 'compensation106',
    'experience', 'noexperience', 'commcode',
] as const;
/** Before the register was asked: afterwards what the file would need is no longer news. */
const NOT_YET_FILED: readonly SubmissionStatus[] = ['DRAFT', 'VALIDATED', 'APPROVED', 'READY'];
const TAKES_A_FILE: readonly SubmissionStatus[] = ['APPROVED', 'READY'];

export function RegisterFilePanel({ submissionId, status, file, files, onWritten }: {
    submissionId: string;
    status: SubmissionStatus;
    file: RegisterFileState;
    files: readonly OfficialFileView[];
    onWritten: () => void;
}) {
    const t = useHrT();
    const nameOf = (field: string) => ((ELEMENTS as readonly string[]).includes(field) ? t(`erp.registerFile.element.${field}`) : field);
    const open = NOT_YET_FILED.includes(status);
    const late = file.late && !file.prescribed;
    const ready = file.canWrite && !file.obstacle && !late && file.missing.length === 0 && file.problems.length === 0;
    const missing = DETAIL_FIELDS.filter((f) => file.missing.includes(f));
    return (
        <div className="space-y-default">
            {open && file.obstacle && (
                <InlineNotice variant="warning" id="erp-register-file-obstacle" title={t('erp.registerFile.noFile')}>
                    {t(`erp.registerFile.obstacle.${file.obstacle}`)}
                </InlineNotice>
            )}
            {open && !file.obstacle && late && (
                <InlineNotice variant="warning" id="erp-register-file-late" title={t('erp.registerFile.late.title')}>
                    {t('erp.registerFile.late.text')}
                </InlineNotice>
            )}
            {open && !file.obstacle && file.late && file.prescribed && (
                <InlineNotice variant="info" id="erp-register-file-carrier">
                    {t('erp.registerFile.late.carrier')}
                </InlineNotice>
            )}
            {open && !file.obstacle && (missing.length > 0 || file.problems.length > 0) && (
                <InlineNotice variant="warning" id="erp-register-file-missing" title={t('erp.registerFile.needs')}>
                    <List>
                        {missing.map((f) => <li key={f}>{t(`erp.official.field.${f}`)}</li>)}
                        {file.problems.map((p) => (
                            <li key={`${p.field}-${p.code}`}>{t('erp.official.problem', { field: nameOf(p.field), what: t(`erp.official.code.${p.code}`) })}</li>
                        ))}
                    </List>
                    <span className="block">{t('erp.registerFile.needsWhere')}</span>
                </InlineNotice>
            )}
            {open && !file.obstacle && file.replaces && (
                <InlineNotice variant="info" id="erp-register-file-replaces">
                    {t('erp.registerFile.replaces')}
                </InlineNotice>
            )}
            {open && !TAKES_A_FILE.includes(status) && !file.obstacle && <p className="text-sm text-content-muted">{t('erp.registerFile.afterApproval')}</p>}
            <OfficialFiles
                files={files}
                program="NAP"
                choices={ready ? [{ key: 'register', label: t('erp.registerFile.write'), path: `/erp/hr/submissions/${submissionId}/file`, body: {} }] : []}
                onWritten={onWritten}
                fieldName={nameOf}
            />
            {(ready || files.length > 0) && <p className="text-sm text-content-muted">{t('erp.registerFile.proofHint')}</p>}
        </div>
    );
}

const List = ({ children }: { children: ReactNode }) => <ul className="list-disc pl-5">{children}</ul>;
