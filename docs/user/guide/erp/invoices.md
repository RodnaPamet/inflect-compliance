---
route: /t/[tenantSlug]/erp/invoices
---

# {{ui:modules.erp.invoices.title}}

Issue invoices for services, and the notes that correct them. Each one is printed in Bulgarian with the fields the VAT law asks for.

## Where to find it

In {{ui:modules.names.ERP}}, choose **{{ui:modules.erp.nav.invoices}}** in the side menu.

## Issue an invoice

1. Choose **{{ui:modules.erp.invoices.newAction}}** and pick the customer.
2. Fill in the day of the tax event, the day of issue and what was sold.
3. Choose **{{ui:modules.erp.invoices.form.confirm}}**. Nothing is issued until you have read the next step.

An invoice is issued within five days of the tax event. From 1 July 2028 it may take ten. A credit or debit note always has five.

An issued invoice cannot be edited. Open it to issue a note that corrects it.

## Cancel a wrong invoice

Open the invoice and choose **{{ui:modules.erp.invoices.step.void}}**. This works until the invoice is in the ledger, has a note, or is in a VAT return. After that, correct it with a note.

If your customer has already put the wrong invoice in their VAT register, they need a cancellation protocol to deduct the VAT on the new one:

1. Issue the correct invoice first, if there is one.
2. Open the cancelled invoice and choose **{{ui:modules.erp.invoices.step.cancellation}}**.
3. Pick the invoice issued in its place, or **{{ui:modules.erp.invoices.cancellation.none}}**.
4. Print it twice, sign both copies with the customer and keep one each. Nothing is sent for you.

You can skip the protocol when both invoices were issued on the same day. From 1 July 2028 a credit note replaces it.

## Services to businesses abroad

You can invoice services to businesses in the EU and outside it. The invoice says why no VAT is charged.

For a business in the EU, check its VAT number in VIES. If VIES does not confirm it, write where you keep other proof that it is a business. Without either, the invoice does not enter your VAT return.

These are not covered yet, and the form says so before you issue:

- goods sold abroad
- private customers abroad
- cash or card payments

## Invoices in another currency

Give how many units of the currency one euro was. The base and the VAT are then also printed in euro. Use the last rate published when the VAT became due, usually on the day of the tax event.

## Your bank account

From 1 July 2028 every invoice and note must show your bank account. Add it to the company's details before then.

No accountant has checked these rules in {{ui:modules.names.ERP}}. Ask yours before you rely on them.
