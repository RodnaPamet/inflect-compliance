/**
 * The words of an evidence-request spreadsheet (Infleqt Audit 4Un, #6457), in
 * the exporter's language: sheet names, column headings, status words and the
 * few cell values the file writes itself. A person's own text (titles,
 * descriptions, names, the firm's field names) is written as they wrote it.
 *
 * The status words are the list's own (`audits.evidenceRequests.status` in
 * `messages/`), held equal by a unit test.
 */
import type { Locale } from '@/lib/locale-constants';

export interface RequestExportWording {
    sheets: { requests: string; documents: string };
    columns: {
        audit: string;
        number: string;
        title: string;
        description: string;
        status: string;
        dueDate: string;
        overdue: string;
        primaryOwner: string;
        requesters: string;
        primaryRequestee: string;
        requestees: string;
        askedOfMe: string;
        tags: string;
        notes: string;
        control: string;
        checklistItem: string;
        linkedEvidence: string;
        clientDocuments: string;
        templateFiles: string;
        releaseDate: string;
        restrictVisibility: string;
        restrictDownloads: string;
        restrictColleagues: string;
        openedAt: string;
        submittedAt: string;
        decidedAt: string;
        returnReason: string;
        // The Documents sheet
        requestNumber: string;
        requestTitle: string;
        kind: string;
        name: string;
        webAddress: string;
        sizeBytes: string;
        addedBy: string;
        addedAt: string;
        itemDescription: string;
        accepted: string;
    };
    kinds: { evidence: string; clientFile: string; clientLink: string; template: string };
    status: Record<'DRAFT' | 'OPEN' | 'SUBMITTED' | 'RETURNED' | 'ACCEPTED' | 'CANCELLED', string>;
    yes: string;
    no: string;
}

const EN: RequestExportWording = {
    sheets: { requests: 'Requests', documents: 'Documents' },
    columns: {
        audit: 'Audit',
        number: 'Number',
        title: 'Title',
        description: 'Description',
        status: 'Status',
        dueDate: 'Due date',
        overdue: 'Overdue',
        primaryOwner: 'Primary owner',
        requesters: 'Requested by',
        primaryRequestee: 'Primary requestee',
        requestees: 'Asked of',
        askedOfMe: 'Asked of me',
        tags: 'Tags',
        notes: 'Notes',
        control: 'Control',
        checklistItem: 'Checklist item',
        linkedEvidence: 'Linked evidence',
        clientDocuments: 'Client documents',
        templateFiles: 'Template files',
        releaseDate: 'Release date',
        restrictVisibility: 'Only the people asked see it',
        restrictDownloads: 'Client users download only their own files',
        restrictColleagues: 'Clients add no colleagues',
        openedAt: 'Opened',
        submittedAt: 'Submitted',
        decidedAt: 'Decided',
        returnReason: 'Return reason',
        requestNumber: 'Request',
        requestTitle: 'Request title',
        kind: 'Kind',
        name: 'Name',
        webAddress: 'Web address',
        sizeBytes: 'Size (bytes)',
        addedBy: 'Added by',
        addedAt: 'Added',
        itemDescription: 'Description',
        accepted: 'Accepted into the evidence register',
    },
    kinds: { evidence: 'Linked evidence', clientFile: 'Client file', clientLink: 'Client web link', template: 'Template file' },
    status: {
        DRAFT: 'Draft',
        OPEN: 'Open',
        SUBMITTED: 'Submitted',
        RETURNED: 'Returned',
        ACCEPTED: 'Accepted',
        CANCELLED: 'Cancelled',
    },
    yes: 'Yes',
    no: 'No',
};

const BG: RequestExportWording = {
    sheets: { requests: 'Искания', documents: 'Документи' },
    columns: {
        audit: 'Одит',
        number: 'Номер',
        title: 'Заглавие',
        description: 'Описание',
        status: 'Статус',
        dueDate: 'Срок',
        overdue: 'Просрочено',
        primaryOwner: 'Основен отговорник',
        requesters: 'Заявители',
        primaryRequestee: 'Основен получател',
        requestees: 'Поискано от',
        askedOfMe: 'Поискано от мен',
        tags: 'Етикети',
        notes: 'Бележки',
        control: 'Контрола',
        checklistItem: 'Точка от одитния списък',
        linkedEvidence: 'Свързани доказателства',
        clientDocuments: 'Документи от клиента',
        templateFiles: 'Файлове шаблони',
        releaseDate: 'Дата на изпращане',
        restrictVisibility: 'Вижда се само от тези, от които е поискано',
        restrictDownloads: 'Клиентите изтеглят само своите файлове',
        restrictColleagues: 'Клиентите не добавят колеги',
        openedAt: 'Отворено',
        submittedAt: 'Изпратено',
        decidedAt: 'Решено',
        returnReason: 'Причина за връщане',
        requestNumber: 'Искане',
        requestTitle: 'Заглавие на искането',
        kind: 'Вид',
        name: 'Име',
        webAddress: 'Уеб адрес',
        sizeBytes: 'Размер (байтове)',
        addedBy: 'Добавено от',
        addedAt: 'Добавено',
        itemDescription: 'Описание',
        accepted: 'Прието в регистъра на доказателствата',
    },
    kinds: { evidence: 'Свързано доказателство', clientFile: 'Файл от клиента', clientLink: 'Уеб връзка от клиента', template: 'Файл шаблон' },
    status: {
        DRAFT: 'Чернова',
        OPEN: 'Отворено',
        SUBMITTED: 'Изпратено',
        RETURNED: 'Върнато',
        ACCEPTED: 'Прието',
        CANCELLED: 'Отменено',
    },
    yes: 'Да',
    no: 'Не',
};

export function requestExportWording(locale: Locale): RequestExportWording {
    return locale === 'bg' ? BG : EN;
}
