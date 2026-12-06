/**
 * The vendor document types (#6017, ISA 402): which ones a row can carry, and
 * which ones a person may record.
 *
 * `VendorDocumentType` is a database enum, and a Prisma client that meets a
 * value it was not generated with fails the whole read. So the three
 * service-organisation report types land in two deploys: this one teaches every
 * reader and lets no writer accept them; deploy 2 set
 * `SERVICE_ORGANISATION_REPORT_TYPES_RECORDABLE`. What is worth guarding:
 *
 *   · THE CLASSIFICATION IS COMPLETE. The client-safe list equals the database
 *     enum, so a value added to one without the other fails here.
 *   · THE BRAKE IS ON, AND IT IS THE ONLY GATE. Since deploy 2 the API schema
 *     accepts every type, the three report types included. (The usecase's own
 *     acceptance is in vendor-usecase.test.ts.)
 *   · EVERY STORED TYPE READS. Each has a label in both catalogs, so a row
 *     written after deploy 2 never shows as a raw code.
 */
import { VendorDocumentType } from '@prisma/client';
import { CreateVendorDocumentSchema } from '@/lib/schemas';
import {
    RECORDABLE_VENDOR_DOCUMENT_TYPES,
    SERVICE_ORGANISATION_REPORT_TYPES,
    SERVICE_ORGANISATION_REPORT_TYPES_RECORDABLE,
    VENDOR_DOCUMENT_TYPES,
    isRecordableVendorDocumentType,
} from '@/lib/vendor-document-types';

const en: unknown = jest.requireActual('../../messages/en.json');
const bg: unknown = jest.requireActual('../../messages/bg.json');
const labelsOf = (catalog: unknown) =>
    (catalog as { vendors: { docTypeLabels: Record<string, string> } }).vendors.docTypeLabels;

describe('vendor document types', () => {
    it('classifies exactly the values the database enum holds', () => {
        expect([...VENDOR_DOCUMENT_TYPES].sort()).toEqual(Object.values(VendorDocumentType).sort());
    });

    it('lets a person record the service-organisation report types since deploy 2', () => {
        expect(SERVICE_ORGANISATION_REPORT_TYPES_RECORDABLE).toBe(true);
        for (const type of SERVICE_ORGANISATION_REPORT_TYPES) {
            expect(isRecordableVendorDocumentType(type)).toBe(true);
            expect(CreateVendorDocumentSchema.safeParse({ type }).success).toBe(true);
        }
    });

    it('accepts every type a row can carry, and nothing else', () => {
        expect([...RECORDABLE_VENDOR_DOCUMENT_TYPES]).toEqual([...VENDOR_DOCUMENT_TYPES]);
        for (const type of VENDOR_DOCUMENT_TYPES) expect(CreateVendorDocumentSchema.safeParse({ type }).success).toBe(true);
        expect(CreateVendorDocumentSchema.safeParse({ type: 'SOC3' }).success).toBe(false);
    });

    it('labels every type a row can carry, in both catalogs', () => {
        for (const catalog of [en, bg]) {
            expect(Object.keys(labelsOf(catalog)).sort()).toEqual([...VENDOR_DOCUMENT_TYPES].sort());
        }
    });
});
