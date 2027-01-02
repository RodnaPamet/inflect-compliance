/**
 * Request schemas for ERP's employment records (Inflect Business P22.1).
 * Strict: a `tenantId`, an employment `status`, a number or an `endedOn` in a
 * body is a 400, never ignored. The profile is any word here, so another kind
 * of employment is answered with why it is not supported.
 */
import { z } from 'zod';
import { HOURS_BASES } from '@/lib/erp/hr/register-codes';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().min(1).max(40);
const version = z.number().int().min(1);
const command = z.string().min(1).max(200);

const terms = z
    .object({
        signedOn: day,
        effectiveFrom: day,
        positionTitle: z.string().max(400),
        occupationCode: z.string().max(40),
        contractBasis: z.enum(['INDEFINITE', 'FIXED_TERM', 'PROBATION']),
        termEndsOn: day.nullable().optional(),
        workDays: z.array(z.number().int()).max(7),
        dailyMinutes: z.number().int(),
        startMinute: z.number().int(),
        breakMinutes: z.number().int(),
        annualLeaveDays: z.number().int(),
        registerBasis: z.string().max(3).nullable().optional(),
        activityCode: z.string().max(4).nullable().optional(),
        workplaceCode: z.string().max(5).nullable().optional(),
        hoursBasis: z.enum(HOURS_BASES).nullable().optional(),
        baseSalary: z.string().max(40).optional(),
        salaryCurrency: z.string().max(3).optional(),
    })
    .strict();

const statutory = {
    statutoryName: z.string().max(400),
    identifierKind: z.enum(['EGN', 'LNCH', 'NAP_SERVICE_NUMBER']),
    personalIdentifier: z.string().max(40),
    bankIban: z.string().max(60).nullable().optional(),
};

export const HrEmploymentListQuery = z
    .object({
        status: z.enum(['PREPARING', 'READY_TO_START', 'ACTIVE', 'ENDED', 'CANCELLED']).optional(),
        q: z.string().max(200).optional(),
        deadline: z.enum(['LATE', 'DUE_SOON']).optional(),
        cursor: id.optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
    })
    .strict();

export const HrEmploymentCreateBody = z
    .object({
        bookId: id,
        employeeId: id,
        accountUserId: id.nullable().optional(),
        contract: terms,
        statutory: z.object(statutory).strict().optional(),
        profile: z.string().min(1).max(60),
        createKey: command,
    })
    .strict();

export const HrContractChangeBody = z
    .object({
        changeKind: z.enum(['AMENDMENT', 'CORRECTION']),
        correctsVersionId: id.optional(),
        terms,
        expectedVersion: version,
        commandId: command,
    })
    .strict();

/** `expectedVersion` is null while nothing is recorded yet. */
export const HrStatutoryBody = z.object({ ...statutory, expectedVersion: version.nullable().optional() }).strict();

export const HrEmploymentVersionBody = z.object({ expectedVersion: version }).strict();

export const HrEmploymentStartBody = z.object({ actualStartOn: day, expectedVersion: version }).strict();

export const HrTerminationBody = z
    .object({
        occurredOn: day,
        effectiveOn: day,
        terminationGround: z.enum(['MUTUAL_AGREEMENT', 'EMPLOYEE_NOTICE', 'EMPLOYER_NOTICE', 'TERM_EXPIRED', 'PROBATION_ENDED', 'DISCIPLINARY', 'OTHER_STATUTORY']),
        expectedVersion: version,
    })
    .strict();

export const HrEmploymentAccountBody = z.object({ accountUserId: id.nullable(), expectedVersion: version }).strict();

export const HrPeopleQuery = z.object({ q: z.string().max(200).optional() }).strict();
