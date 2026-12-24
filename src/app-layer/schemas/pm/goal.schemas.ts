/**
 * Request schemas for the PM module's goals and initiatives (Islestone module
 * A16; Islestone's `src/lib/schemas/goal.ts`, sub-phase 3.2, same licensor).
 * Every body is `.strict()`; due dates are date-only (`YYYY-MM-DD`), never
 * passed through a time zone. The usecases sanitise titles, names and
 * descriptions and check their lengths again.
 */
import { z } from 'zod';

import { GOAL_DESCRIPTION_MAX, GOAL_TITLE_MAX, INITIATIVE_NAME_MAX } from '@/lib/pm/goals/limits';

import { DateOnly } from './date-only.schemas';

const Id = z.string().min(1).max(64);

export const GOAL_STATUSES = ['PLANNED', 'STARTED', 'COMPLETED', 'CANCELLED'] as const;
export const INITIATIVE_STATUSES = GOAL_STATUSES;
export const HEALTH_VALUES = ['ON_TRACK', 'AT_RISK', 'OFF_TRACK', 'COMPLETED'] as const;

const Description = z.string().max(GOAL_DESCRIPTION_MAX);

export const CreateGoalSchema = z
    .object({
        title: z.string().min(1).max(GOAL_TITLE_MAX),
        description: Description.nullish(),
        parentId: Id.nullish(),
        status: z.enum(GOAL_STATUSES).optional(),
        dueDate: DateOnly.nullish(),
        leadUserId: Id.nullish(),
    })
    .strict();

export const UpdateGoalSchema = z
    .object({
        title: z.string().min(1).max(GOAL_TITLE_MAX).optional(),
        description: Description.nullable().optional(),
        parentId: Id.nullable().optional(),
        status: z.enum(GOAL_STATUSES).optional(),
        dueDate: DateOnly.nullable().optional(),
        leadUserId: Id.nullable().optional(),
    })
    .strict();

export const CreateInitiativeSchema = z
    .object({
        name: z.string().min(1).max(INITIATIVE_NAME_MAX),
        description: Description.nullish(),
        goalId: Id.nullish(),
        status: z.enum(INITIATIVE_STATUSES).optional(),
        dueDate: DateOnly.nullish(),
        leadUserId: Id.nullish(),
    })
    .strict();

export const UpdateInitiativeSchema = z
    .object({
        name: z.string().min(1).max(INITIATIVE_NAME_MAX).optional(),
        description: Description.nullable().optional(),
        goalId: Id.nullable().optional(),
        status: z.enum(INITIATIVE_STATUSES).optional(),
        dueDate: DateOnly.nullable().optional(),
        leadUserId: Id.nullable().optional(),
    })
    .strict();

export const SetArchivedSchema = z.object({ archived: z.boolean() }).strict();

/** The goals and initiatives lists' query (`GET /pm/goals`, `GET /pm/initiatives`). */
export const GoalListQuerySchema = z
    .object({
        status: z.string().max(200).optional(),
        archived: z.enum(['true', 'false']).optional(),
        deleted: z.enum(['true', 'false']).optional(),
        leadUserId: Id.optional(),
        health: z.string().max(200).optional(),
        goalId: Id.optional(),
    })
    .strict();

/** `GET /pm/roadmap` (A16e): the roadmap's filters (`src/lib/pm/goals/roadmap.ts`). */
export const RoadmapQuerySchema = z
    .object({
        goalId: Id.optional(),
        initiativeId: Id.optional(),
        teamId: Id.optional(),
        leadUserId: Id.optional(),
        health: z.string().max(200).optional(),
        status: z.string().max(200).optional(),
        archived: z.enum(['true', 'false']).optional(),
        groupBy: z.enum(['initiative', 'goal']).optional(),
    })
    .strict();

export type RoadmapQuery = z.infer<typeof RoadmapQuerySchema>;

export const SetProjectInitiativeSchema = z.object({ initiativeId: Id.nullable() }).strict();

/** `PUT /pm/work-items/:id/goal` (A16b): one goal of the workspace, or `null` to clear it. */
export const SetWorkItemGoalSchema = z.object({ goalId: Id.nullable() }).strict();

/** `PUT /pm/goals/:id/health`, `PUT /pm/initiatives/:id/health` (decisions 205 and 214): `null` is "No health set". */
export const SetHealthSchema = z.object({ health: z.enum(HEALTH_VALUES).nullable() }).strict();
