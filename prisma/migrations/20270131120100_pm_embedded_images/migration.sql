-- Islestone module A32h: only a page's own file is EMBEDDED (Islestone's
-- `Attachment_embedded_on_pages` and `FileUpload_embedded_on_pages`, its
-- migration 20270109120100_files, same licensor), beside A32f's rule: only a
-- checklist record's file is GENERATED, and it is always so. A canvas is a page.
--
-- Replaces A32f's two CHECKs. Every row there is LISTED or GENERATED, so each
-- holds the new one as it stands.

ALTER TABLE "pm"."Attachment" DROP CONSTRAINT "Attachment_placement_parent";
ALTER TABLE "pm"."Attachment" ADD CONSTRAINT "Attachment_placement_parent" CHECK (
    ("placement" = 'GENERATED') = ("parent" = 'CHECKLIST_RECORD') AND ("placement" <> 'EMBEDDED' OR "parent" = 'PAGE')
);
ALTER TABLE "pm"."FileUpload" DROP CONSTRAINT "FileUpload_placement_parent";
ALTER TABLE "pm"."FileUpload" ADD CONSTRAINT "FileUpload_placement_parent" CHECK (
    ("placement" = 'GENERATED') = ("parent" = 'CHECKLIST_RECORD') AND ("placement" <> 'EMBEDDED' OR "parent" = 'PAGE')
);
