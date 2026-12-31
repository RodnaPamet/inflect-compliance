/**
 * The last line of an email the product itself sends about somebody's account or an
 * invitation: where to write when something is wrong. An email a workspace sends to its
 * own people or to outsiders (a digest, a questionnaire, a request for evidence) carries
 * none: its reader's questions are for that workspace.
 *
 * With no support address named, both parts are empty and the email is as it was.
 */
import { supportEmail } from './support-email';

export interface SupportLine {
    /** Lines to add at the end of the plain text. */
    text: string[];
    /** The same as HTML, escaped, or ''. */
    html: string;
}

const inEnglish = (address: string): string => `Questions, or something wrong? Write to ${address}.`;

/** `say` words it in the email's language; the emails that are in English only pass none. */
export function supportLine(say: (address: string) => string = inEnglish): SupportLine {
    const address = supportEmail();
    if (!address) return { text: [], html: '' };
    const line = say(address);
    return { text: ['', line], html: `<p style="color:#667085;font-size:13px">${escapeHtml(line)}</p>` };
}

const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
