/**
 * The answer a request read of its workspace's modules stands for that request alone
 * (`src/lib/server/request-module-access.ts`). Two things hold it there: only the context
 * builders keep one, right after the read that made the context, and only the module gate
 * takes one.
 */
import fs from 'node:fs';
import { repoFiles, repoRelative } from '../helpers/repo-files';

const HOME = 'src/lib/server/request-module-access.ts';

const users = (name: string) =>
    repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
        .filter((file) => repoRelative(file) !== HOME && fs.readFileSync(file, 'utf8').includes(`${name}(`))
        .map(repoRelative)
        .sort();

it('only the context builders keep the answer', () => {
    expect(users('keepModuleAccess')).toEqual(['src/app-layer/context.ts']);
});

it('and only the module gate takes it', () => {
    expect(users('requestReadThatItHolds')).toEqual(['src/lib/server/module-grants.server.ts']);
});
