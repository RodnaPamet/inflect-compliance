/**
 * SP-F3 — .docx detection + DOCX→sanitised-HTML conversion, on real Word
 * packages through the real converter.
 *
 * A Word document is a ZIP somebody else wrote, and it is converted in a
 * process every tenant shares. So what it may unpack to is bounded, by bytes
 * and by the number of XML elements (each becomes objects several hundred bytes
 * in size), and its pictures, which policy content never keeps, are not
 * unpacked at all.
 */
import JSZip from 'jszip';

import { docxToPolicyHtml, isDocxItem } from '@/app-layer/integrations/providers/sharepoint/docx';
import type { JSZipEntryStream } from '@/lib/archive/inflate-entry';
import { understateUncompressedSize } from '../helpers/zip-size-lie';

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const rels = (...items: string[]) =>
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.join('')}</Relationships>`;

async function docx(body: string, extra: Record<string, string | Buffer> = {}): Promise<Buffer> {
    const zip = new JSZip();
    zip.file(
        '[Content_Types].xml',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="png" ContentType="image/png"/>' +
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    );
    zip.file('_rels/.rels', rels(`<Relationship Id="r1" Type="${REL}/officeDocument" Target="word/document.xml"/>`));
    zip.file(
        'word/_rels/document.xml.rels',
        rels(
            `<Relationship Id="rPic" Type="${REL}/image" Target="media/logo.png"/>`,
            `<Relationship Id="rBad" Type="${REL}/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>`,
        ),
    );
    zip.file(
        'word/document.xml',
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}"><w:body>${body}</w:body></w:document>`,
    );
    for (const [name, content] of Object.entries(extra)) zip.file(name, content);
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
const p = (text: string, style = '') =>
    `<w:p>${style && `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`}<w:r><w:t>${text}</w:t></w:r></w:p>`;

const TOO_LARGE = /too large to convert/;

describe('isDocxItem', () => {
    it('detects by .docx name', () => {
        expect(isDocxItem('Policy.docx')).toBe(true);
        expect(isDocxItem('POLICY.DOCX')).toBe(true);
        expect(isDocxItem('notes.md')).toBe(false);
        expect(isDocxItem(undefined)).toBe(false);
    });
    it('detects by Word mime type', () => {
        expect(isDocxItem(undefined, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(true);
        expect(isDocxItem(undefined, 'application/pdf')).toBe(false);
    });
});

describe('docxToPolicyHtml', () => {
    it('converts a Word document and sanitises the result', async () => {
        const html = await docxToPolicyHtml(
            await docx(
                p('Access policy', 'Heading1') +
                    p('Reviewed each quarter: проверка.') +
                    '<w:p><w:hyperlink r:id="rBad"><w:r><w:t>link</w:t></w:r></w:hyperlink></w:p>',
            ),
        );
        expect(html).toContain('Access policy');
        expect(html).toContain('<p>Reviewed each quarter: проверка.</p>');
        expect(html).toContain('link');
        expect(html).not.toContain('javascript:');
    });

    it('converts a document of several hundred pages', async () => {
        const html = await docxToPolicyHtml(await docx(p('The owner reviews access each quarter.').repeat(10_000)));
        expect(html.match(/<p>/g)).toHaveLength(10_000);
    });

    it('refuses a document with more elements than the bound', async () => {
        await expect(docxToPolicyHtml(await docx('<w:p/>'.repeat(200_001)))).rejects.toThrow(TOO_LARGE);
    });

    it('counts the bound over every part it reads, not each on its own', async () => {
        const styles = (n: number) =>
            `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${'<w:x/>'.repeat(n)}</w:styles>`;
        const doc = await docx('<w:p/>'.repeat(120_000), { 'word/styles.xml': styles(120_000) });
        await expect(docxToPolicyHtml(doc)).rejects.toThrow(TOO_LARGE);
    });

    it('refuses a document whose text unpacks past the byte bound, whatever size it declares', async () => {
        const honest = await docx(p('x'.repeat(9 * 1024 * 1024)));
        await expect(docxToPolicyHtml(honest)).rejects.toThrow(TOO_LARGE);
        await expect(
            docxToPolicyHtml(understateUncompressedSize(honest, 'word/document.xml', 1000)),
        ).rejects.toThrow(TOO_LARGE);
    });

    it('takes no output rules from the document itself', async () => {
        const html = await docxToPolicyHtml(await docx(p('Plain'), { 'mammoth/style-map': 'p => h6:fresh' }));
        expect(html).toBe('<p>Plain</p>');
    });

    it('never unpacks a picture, which policy content does not keep', async () => {
        type Streamable = { name: string; internalStream(type: string): JSZipEntryStream };
        const proto = Object.getPrototypeOf(new JSZip().file('probe', 'x').file('probe')) as Streamable;
        const real = proto.internalStream;
        const read: string[] = [];
        const spy = jest.spyOn(proto, 'internalStream').mockImplementation(function (this: Streamable, type) {
            read.push(this.name);
            return real.call(this, type);
        });
        try {
            const picture =
                `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">` +
                `<a:graphic xmlns:a="${DRAWING}"><a:graphicData uri="${PIC}"><pic:pic xmlns:pic="${PIC}"><pic:blipFill>` +
                '<a:blip r:embed="rPic"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
            const html = await docxToPolicyHtml(await docx(p('Before') + picture + p('After'), { 'word/media/logo.png': Buffer.alloc(2048, 7) }));
            expect(html).toContain('Before');
            expect(html).toContain('After');
            expect(html).not.toContain('<img');
        } finally {
            spy.mockRestore();
        }
        expect(read).toContain('word/document.xml');
        expect(read).not.toContain('word/media/logo.png');
    });
});
