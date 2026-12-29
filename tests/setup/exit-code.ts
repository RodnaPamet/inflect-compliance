/**
 * Whether an exit code was left behind while a test file ran (#6941).
 *
 * Jest hands each test file a copy of `process`, but `exitCode` is an accessor, and the
 * copy keeps it. So whoever sets it sets it for Jest itself, and where the tests run in
 * Jest's own process, as each shard on CI does (`--runInBand`), the run ends red with
 * every test passed. Jest does so too: it sets 1 when something that a finished test file
 * did not wait for loads a module or prints. It says so in one line, which stood once
 * among 219,000 others, and the pull request was thrown out of the merge queue.
 *
 * Registered in `setupFilesAfterEnv` of every project, so each file is asked twice: as it
 * begins, for what came before it, and once its tests have run. What was left is taken
 * back and fails the file, so that the run's own summary says where to look. A test that
 * means to set an exit code puts it back itself, inside the test.
 */
type ExitCodeHolder = { exitCode?: NodeJS.Process['exitCode'] };

/** Take back an exit code that stands on `holder`, and say what that means; null where there is none. */
export function takeBackExitCode(holder: ExitCodeHolder, when: string): string | null {
    const left = holder.exitCode;
    if (left === undefined || left === null || left === 0) return null;
    holder.exitCode = undefined;
    return [
        `process.exitCode stood at ${left} ${when}, which would end the whole run red with every test passed.`,
        'Jest sets it when a test file that is over still loads a module or prints: look above for "after the Jest environment has been torn down",',
        'which names the file, or for "Cannot log after tests are done". That file has to wait for everything it starts.',
        'Without such a line, the code under test set it (tests/setup/exit-code.ts).',
    ].join('\n');
}

const before = takeBackExitCode(process, 'before this test file began');

afterAll(() => {
    const said = before ?? takeBackExitCode(process, 'once the tests of this file had run');
    if (said) throw new Error(said);
});
