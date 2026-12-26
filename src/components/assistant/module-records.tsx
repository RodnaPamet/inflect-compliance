'use client';

/**
 * How each module draws its records below an answer (Islestone module 6.4b),
 * or `null` for one that draws none.
 *
 * The one file of the assistant that names a module's component, through a
 * seam in `eslint-rules/module-boundaries.js`. Each is a chunk of its own,
 * fetched with the first answer that has a record to draw: a workspace without
 * the module never loads it. If it does not arrive, the answer stays, with its
 * links.
 */
import type { ComponentType } from 'react';
import dynamic from 'next/dynamic';

import type { GrantedModuleId } from '@/lib/modules/gate';

import type { ModuleRecordsProps } from './answer-links';

const Nothing = () => null;

export const MODULE_RECORDS: Readonly<Record<GrantedModuleId, ComponentType<ModuleRecordsProps> | null>> = {
    CRM: null,
    ERP: null,
    PM: dynamic<ModuleRecordsProps>(() => import('@/components/pm/assistant/AnswerRecords').then((m) => m.AnswerRecords).catch(() => Nothing), { ssr: false }),
};
