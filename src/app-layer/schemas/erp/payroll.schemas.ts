/**
 * Request schemas for ERP's payroll (Inflect Business P23). Strict: a
 * `tenantId`, a status, a total, a preparer or an approver in a body is a 400,
 * never ignored. An amount is decimal text, never a JSON number. A command id
 * may come in the `Idempotency-Key` header instead of the body; the usecase
 * refuses a request with neither.
 */
import { z } from 'zod';
import { SALARY_INSTRUCTION_WITHDRAWAL_CODES } from '@/app-layer/usecases/erp/hr/payroll/instructions';
import { PAY_RUN_DISCARD_CODES } from '@/app-layer/usecases/erp/hr/payroll/run-decisions';
import { PAYROLL_POSTING_ROLES } from '@/lib/erp/payroll/posting';
import { RELIEF_CHILDREN_MAX } from '@/lib/erp/payroll/reliefs';
import { PAY_COMPONENT_KINDS } from '@/lib/erp/payroll/types';

const id = z.string().min(1).max(40);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const amount = z.string().max(40);
const reference = z.string().max(1000);
const note = z.string().max(4000).nullable().optional();
const whole = z.number().int().min(0).max(100_000_000);
const version = z.number().int().min(1);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const commandId = z.string().min(1).max(200).optional();

export const PayrollBookQuery = z.object({ bookId: id }).strict();

export const PayrollRuleReviewBody = z
    .object({
        bookId: id,
        rulesetCode: z.string().min(1).max(40),
        rulesetHash: hash,
        verdict: z.enum(['APPROVED', 'REJECTED']),
        evidenceReference: reference,
    })
    .strict();

export const PayrollProfileBody = z
    .object({
        bookId: id,
        effectiveFrom: month,
        economicActivityCode: z.string().max(40),
        workAccidentBp: whole,
        /** Lowest insurable income a month by occupation group, 1 to 9. */
        occupationFloors: z.record(z.string().regex(/^[1-9]$/), amount),
        overtimeBp: whole,
        holidayBp: whole,
        nightPerHourMilli: whole,
        sourceReference: reference,
        commandId,
    })
    .strict();

export const PayrollProfileDecisionBody = z.object({ expectedVersion: version, decision: z.enum(['APPROVED', 'REJECTED']) }).strict();

/** Every part of payroll is given its account: a map with one missing is a 400. */
export const PayrollPostingMapBody = z
    .object({
        bookId: id,
        /** The map the page showed: 0 before the first. */
        expectedMapNumber: z.number().int().min(0),
        accounts: z.record(z.enum(PAYROLL_POSTING_ROLES), id),
    })
    .strict();

export const PayTermsBody = z
    .object({
        effectiveFrom: month,
        workerKind: z.enum(['STANDARD', 'PENSIONER', 'SPECIALIST']),
        labourCategory: z.enum(['I', 'II', 'III']),
        pensionCohort: z.enum(['BORN_BEFORE_1960', 'BORN_FROM_1960']),
        sourceReference: reference,
        /** The terms the page showed: 0 before the first. */
        expectedNumber: z.number().int().min(0),
    })
    .strict();

export const PayComponentBody = z
    .object({
        componentKind: z.enum(PAY_COMPONENT_KINDS),
        label: z.string().max(400),
        amount,
        fromPeriod: month,
        toPeriod: month.nullable().optional(),
        sourceReference: reference,
        commandId,
    })
    .strict();

/** A whole statement: an empty list and no reduced capacity end the reliefs. */
export const ReliefStatementBody = z
    .object({
        effectiveFrom: month,
        children: z.array(z.object({ bornOn: day, disabled: z.boolean() }).strict()).max(RELIEF_CHILDREN_MAX),
        reducedCapacity: z.object({ throughPeriod: month.nullable() }).strict().nullable(),
        sourceReference: reference,
        expectedNumber: z.number().int().min(0),
    })
    .strict();

export const PayComponentEndBody = z.object({ employmentId: id, expectedVersion: version, toPeriod: month }).strict();

export const PayRunListQuery = z
    .object({
        bookId: id,
        periodCode: month.optional(),
        status: z.enum(['PREPARED', 'SUBMITTED', 'APPROVED', 'DISCARDED']).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().min(1).max(40).optional(),
    })
    .strict();

/** A regular run and a correction are asked for in the same words. */
export const PayRunPrepareBody = z
    .object({ bookId: id, periodCode: month, paymentOn: day, withholdingOn: day, accrualOn: day.optional(), note, commandId })
    .strict();

export const PayRunVersionBody = z.object({ expectedVersion: version }).strict();

export const PayRunApproveBody = z
    .object({
        expectedVersion: version,
        /** The hash of the figures the approver was shown. */
        resultsHash: hash,
        acknowledgeIsolated: z.boolean().optional(),
        acknowledgeSmallGroup: z.boolean().optional(),
    })
    .strict();

/** Withdrawing says out loud that nobody was paid: anything but `true` is a 400. */
export const SalaryInstructionWithdrawalBody = z
    .object({ expectedVersion: version, withdrawalCode: z.enum(SALARY_INSTRUCTION_WITHDRAWAL_CODES), confirmNotPaid: z.literal(true) })
    .strict();

export const PayRunDiscardBody = z.object({ expectedVersion: version, discardCode: z.enum(PAY_RUN_DISCARD_CODES), note }).strict();

export const PayrollTotalsQuery = z.object({ bookId: id, periodCode: month }).strict();
