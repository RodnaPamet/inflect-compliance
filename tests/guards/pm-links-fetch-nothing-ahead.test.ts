/**
 * The project module's links fetch nothing ahead (`src/components/pm/links.tsx`; load, H8).
 *
 * Next.js fetches the page behind every link that comes into view: a project's page fetched
 * seven others, and the list of projects one for each project. So a component of the module
 * takes its links from the module's own file, which every shared link in turn asks for
 * nothing ahead.
 */
import fs from 'node:fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const HOME = 'src/components/pm/links.tsx';
const IS_OF_THE_MODULE = /^src\/(components\/pm|app\/t\/\[tenantSlug\]\/\(app\)\/pm)\//;
const SHARED_LINK = /import\s+(?!type\b)([^;]*?)\s+from\s+'(next\/link|@\/components\/ui\/(?:text-link|table-title-cell))'/g;
/** What those files also hold and is no link: buttons in a link's dress, and a class name. */
const NO_LINK = new Set(['TextButton', 'TableTitleButton', 'TEXT_LINK_HIT_AREA']);

/** The links a file takes from somewhere else than the module's own file. */
const sharedLinksIn = (source: string) =>
    [...source.matchAll(SHARED_LINK)].flatMap(([, names, from]) =>
        names!
            .replaceAll(/[{}\s]+/g, ' ')
            .split(',')
            .map((name) => name.trim().split(' as ')[0]!)
            .filter((name) => name !== '' && !NO_LINK.has(name))
            .map((name) => `${name} from ${from}`),
    );

const files = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map((file) => ({ file, name: repoRelative(file) }))
    .filter(({ name }) => IS_OF_THE_MODULE.test(name));

it('no component of the module takes a link from outside its own file', () => {
    expect(files.length).toBeGreaterThan(300);
    expect(files.filter(({ name }) => name !== HOME).flatMap(({ file, name }) => sharedLinksIn(fs.readFileSync(file, 'utf8')).map((link) => `${name}: ${link}`))).toEqual([]);
});

it('and that file asks for nothing ahead, in each of its links', () => {
    const source = fs.readFileSync(files.find(({ name }) => name === HOME)!.file, 'utf8');
    expect(sharedLinksIn(source)).toEqual(['NextLink from next/link', 'TableTitleCell from @/components/ui/table-title-cell', 'TextLink from @/components/ui/text-link']);
    expect(source.match(/prefetch=\{false\} \{\.\.\.props\}/g)).toHaveLength(3);
});

it('a page’s placeholder is drawn in the browser, not sent with every answer', () => {
    const loading = files.filter(({ name }) => name.endsWith('/loading.tsx'));
    expect(loading.length).toBeGreaterThan(40);
    expect(loading.filter(({ file }) => fs.readFileSync(file, 'utf8').includes('@/components/ui/skeleton')).map(({ name }) => name)).toEqual([]);
    expect(fs.readFileSync('src/components/pm/skeletons.tsx', 'utf8').startsWith("'use client';")).toBe(true);
});

it('sees what it looks for', () => {
    expect(sharedLinksIn(`import Link from 'next/link';\nimport { TextButton, TextLink as Plain } from '@/components/ui/text-link';`)).toEqual(['Link from next/link', 'TextLink from @/components/ui/text-link']);
    expect(sharedLinksIn(`import { TextButton } from '@/components/ui/text-link';\nimport Link, { TextLink } from '@/components/pm/links';`)).toEqual([]);
});
