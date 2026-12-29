/**
 * An exit code that somebody left behind is taken back and spoken of
 * (`tests/setup/exit-code.ts`, #6941). The set-up runs around this very file too, so the
 * last case also shows that a test which takes its own back is let through.
 */
import { takeBackExitCode } from '../setup/exit-code';

describe('an exit code that is left behind', () => {
    it.each([1, 2, '3'])('%s is taken back, and it is said when it was found', (exitCode) => {
        const holder = { exitCode };
        expect(takeBackExitCode(holder, 'here')).toMatch(new RegExp(`^process\\.exitCode stood at ${exitCode} here,`));
        expect(holder.exitCode).toBeUndefined();
        expect(takeBackExitCode(holder, 'here')).toBeNull();
    });

    it.each([undefined, null, 0])('%s is none', (exitCode) => {
        expect(takeBackExitCode({ exitCode }, 'here')).toBeNull();
    });

    it("is Jest's own, whoever sets it: the copy of process that a test gets does not keep it to itself", () => {
        const { get, set } = Object.getOwnPropertyDescriptor(process, 'exitCode') ?? {};
        expect([typeof get, typeof set]).toEqual(['function', 'function']);
        process.exitCode = 7;
        expect(takeBackExitCode(process, 'here')).toContain('at 7 ');
        expect(process.exitCode).toBeUndefined();
    });
});
