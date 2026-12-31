/**
 * `<SortOrder>` — the DataTable column-header sort indicator.
 *
 * Which of its two triangles is full is all it says, so that is what is held
 * here. It draws without an animation engine: it is exported from the icons
 * barrel, which the shell's primitives import, so an engine import here is
 * an engine in every route's first load.
 */
import { render } from '@testing-library/react';
import * as React from 'react';
import * as fs from 'fs';
import * as path from 'path';
import { SortOrder } from '@inflect/ui/components/ui/icons/sort-order';
import { codeOf } from '../helpers/source-blocks';

describe('SortOrder', () => {
    it.each([
        ['asc', { asc: true, desc: false }],
        ['desc', { asc: false, desc: true }],
        [null, { asc: false, desc: false }],
    ] as const)('order=%s: the triangle the column follows is full, the other faint', (order, full) => {
        const { container } = render(<SortOrder order={order} />);
        const paths = [...container.querySelectorAll('path')];
        expect(paths.map((p) => p.getAttribute('data-order'))).toEqual(['asc', 'desc']);
        for (const p of paths) expect(p.classList.contains('opacity-40')).toBe(!full[p.getAttribute('data-order') as 'asc' | 'desc']);
    });

    it('needs no animation engine: the icon is in every route through the icons barrel', () => {
        // Comments masked: the docblock names framer-motion, the code must not.
        const src = codeOf(
            fs.readFileSync(
                path.join(__dirname, '..', '..', 'packages/ui/src/components/ui/icons/sort-order.tsx'),
                'utf8',
            ),
        );
        expect(src).not.toMatch(/from ["']motion|from ["']framer-motion/);
    });
});
