# Work out the client's margins

You work out what each of the client's products sold for, what it cost and what was left, in every period, find the products whose margins need a look, decide about each, and conclude. The page works out the figures. The judgement is yours.

## Before you start

- You do fieldwork on this client, and the audit is planned or in progress.
- The client's sales are imported, one line per sale or return. See [Import the client's data](import-client-data.md).
- If some lines give no cost, import the client's purchase costs for the same periods too.

## Work out the margin

1. Click **{{ui:nav.profitability}}** in the sidebar, and then **{{ui:auditProfitability.newAction}}**.
2. Choose the sales and the periods. Give the VAT rate if the page asks for it.
3. If some lines give no cost, choose the purchase costs.
4. Look at what makes a margin thin and a move sharp, and change what does not fit this client.
5. Click **{{ui:auditProfitability.form.make}}**.

## Check that it reconciles

Read **{{ui:auditProfitability.reconcile.title}}** first. Every check should read **{{ui:auditProfitability.reconcile.badge.MATCH}}**. If one reads **{{ui:auditProfitability.reconcile.badge.DIFFERS}}**, do not use the margin: work it out again, and if it still differs, tell us.

## Read what it found and decide

1. Read the warnings, and how many lines have no cost.
2. Open each exception and read its products, the largest shortfall first.
3. Click a product, choose what its shortfall is, how much of it is explained, and say how you know in the note.
4. Compare with an earlier year under **{{ui:auditProfitability.compare.title}}** where you have one.

## Conclude and keep it for the file

Write your conclusion under **{{ui:auditInventoryCount.conclusion.title}}**. A partner or a manager who did not write it reviews it. Click **{{ui:auditProfitability.result.excel}}** or **{{ui:auditProfitability.result.pdf}}** for the file.

## How the figures are worked out

- **Revenue** is a line's value without VAT: its amount, or its quantity times its price. Where the sales include VAT, it is taken out of each line at the rate you give.
- **Cost** is the line's own cost. Where it has none and you chose purchase costs, it is the line's quantity times the average cost of the same product's purchases in the same period: their value divided by their quantity. Purchase costs with VAT have it taken out too.
- **Returns** are lines with a negative quantity. They take revenue and cost off, in the period they are dated.
- **Margin** is revenue less cost. It is given only where every line has a cost; otherwise the figure says so and gives no margin, never a margin of the whole price.
- **Margin rate** is the margin as a share of revenue, in tenths of a percent.
- **Currency.** Every amount is in the sales' currency. Purchase costs in the other of the lev and the euro are turned at the fixed rate of 1.95583 levs to the euro. Any other two currencies are not compared.
- **Rounding.** Each line's revenue and cost are kept in whole millionths, rounded once, half away from zero. Totals add up those kept values, so nothing is rounded twice. Amounts are shown to the cent and rates to a tenth of a percent, both half away from zero: 0.005 is shown as 0.01 and −0.005 as −0.01. A shown total can therefore differ by a cent from the sum of the shown parts; the reconciliation compares the kept values, not the shown ones.
- **The same everywhere.** The page, the Excel file and the PDF write every figure by these rules, so they agree to the cent. The Excel file holds the amounts as numbers, to the millionth.
