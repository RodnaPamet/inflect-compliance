'use client';

/**
 * The words an electrical design's shapes draw and say, in the reader's language
 * (Islestone module A34d; Islestone keeps them in its `CanvasEditor.tsx`,
 * sub-phases 4.6d and 4.6e, same licensor). A ref, not a value: tldraw draws a
 * shape, and an export, outside the page's own render.
 */
import { useTranslations } from 'next-intl';
import { useLayoutEffect, useRef, type RefObject } from 'react';

import { TITLE_BLOCK_FIELDS, type TitleBlockField } from '@/lib/pm/electrical/spec';

import type { ElectricalWords } from './electrical-tldraw';
import { symbolItemTitle, type ElectricalTranslator } from './table-words';

export function useElectricalWords(): RefObject<ElectricalWords> {
    const t = useTranslations('modules.pm.electrical');
    const words = (): ElectricalWords => ({
        itemTitle: (props) => symbolItemTitle(t as unknown as ElectricalTranslator, props),
        symbol: (symbol) => t(`symbols.${symbol}`),
        conductor: t('inspector.conductor'),
        titleBlock: t('titleBlock.heading'),
        titleBlockFields: Object.fromEntries(TITLE_BLOCK_FIELDS.map((field) => [field, t(`titleBlock.${field}`)])) as Record<TitleBlockField, string>,
        arrayLayout: t('inspector.arrayLayout'),
        notToScale: t('layout.notToScale'),
        facing: (tilt, azimuth) =>
            [tilt === undefined ? null : t('layout.tilt', { value: tilt }), azimuth === undefined ? null : t('layout.azimuth', { value: azimuth })].filter((part) => part !== null).join(', '),
    });
    const ref = useRef<ElectricalWords>(undefined as unknown as ElectricalWords);
    if (ref.current === undefined) ref.current = words();
    useLayoutEffect(() => {
        ref.current = words();
    });
    return ref;
}
