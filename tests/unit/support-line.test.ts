/**
 * The last line of the product's own emails (owner decision 867): the deployment's support
 * address, or no line at all.
 */
import { supportEmail } from '@/lib/support/support-email';
import { supportLine } from '@/lib/support/support-line';

const before = process.env.SUPPORT_EMAIL;
afterEach(() => {
    if (before === undefined) delete process.env.SUPPORT_EMAIL;
    else process.env.SUPPORT_EMAIL = before;
});

it.each([undefined, '', '   '])('adds nothing where no address is named (%p)', (value) => {
    if (value === undefined) delete process.env.SUPPORT_EMAIL;
    else process.env.SUPPORT_EMAIL = value;
    expect(supportEmail()).toBeUndefined();
    expect(supportLine()).toEqual({ text: [], html: '' });
});

it('names the address after an empty line, in English unless told otherwise', () => {
    process.env.SUPPORT_EMAIL = ' help@example.com ';
    expect(supportLine().text).toEqual(['', 'Questions, or something wrong? Write to help@example.com.']);
    expect(supportLine((address) => `Пишете на ${address}.`).text).toEqual(['', 'Пишете на help@example.com.']);
});

it('escapes what it puts into HTML', () => {
    process.env.SUPPORT_EMAIL = "o'neil@example.com";
    expect(supportLine((address) => `<b>"${address}" & co</b>`).html).toContain("&lt;b&gt;&quot;o'neil@example.com&quot; &amp; co&lt;/b&gt;");
});
