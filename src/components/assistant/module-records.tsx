'use client';

/**
 * How each module draws its records below an answer (Islestone module 6.4b),
 * how it shows what the answer proposed about them (6.4c) and the list a person
 * asked for (7.3), or `null` for one that does not.
 *
 * The one file of the assistant that names a module's components, through the
 * seams in `eslint-rules/module-boundaries.js`. Each is a chunk of its own,
 * fetched with the first answer that has something of it to draw: a
 * workspace without the module never loads it. If the records do not arrive, the
 * answer stays, with its links; if the proposals do not, the note that leads to
 * the review queue stands in their place, and a list's plain link in its card's.
 */
import type { ComponentType } from 'react';
import dynamic from 'next/dynamic';

import type { GrantedModuleId } from '@/lib/modules/gate';

import type { ModuleListProps, ModuleRecordsProps, ModuleSuggestionsProps } from './answer-links';

const Nothing = () => null;
const Fallback = ({ fallback }: Pick<ModuleSuggestionsProps, 'fallback'>) => fallback;

export const MODULE_RECORDS: Readonly<Record<GrantedModuleId, ComponentType<ModuleRecordsProps> | null>> = {
    CRM: dynamic<ModuleRecordsProps>(() => import('@/components/crm/assistant/AnswerRecords').then((m) => m.AnswerRecords).catch(() => Nothing), { ssr: false }),
    ERP: null,
    PM: dynamic<ModuleRecordsProps>(() => import('@/components/pm/assistant/AnswerRecords').then((m) => m.AnswerRecords).catch(() => Nothing), { ssr: false }),
};

export const MODULE_SUGGESTIONS: Readonly<Record<GrantedModuleId, ComponentType<ModuleSuggestionsProps> | null>> = {
    CRM: null,
    ERP: null,
    PM: dynamic<ModuleSuggestionsProps>(() => import('@/components/pm/assistant/AnswerSuggestions').then((m) => m.AnswerSuggestions).catch(() => Fallback), { ssr: false }),
};

export const MODULE_LISTS: Readonly<Record<GrantedModuleId, ComponentType<ModuleListProps> | null>> = {
    CRM: null,
    ERP: null,
    PM: dynamic<ModuleListProps>(() => import('@/components/pm/assistant/AnswerList').then((m) => m.AnswerList).catch(() => Fallback), { ssr: false }),
};
