-- Islestone 8.1a: the offer PM can be read; nobody writes it yet.
--
-- A container whose client was generated without the value fails the whole
-- read of a subscription or a billing event that carries it. So this release
-- teaches every reader the value and writes no row with it: the one writer
-- refuses the offer (SOLD_OFFERS, src/lib/billing/module-plans.ts). No
-- organization's access moves, and nobody is charged.
--
-- One statement, safe to run again, and it cannot fail on real data.
ALTER TYPE "ModuleOffer" ADD VALUE IF NOT EXISTS 'PM';
