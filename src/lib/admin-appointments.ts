import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { getAdminSessionFromRequest, type AdminSession } from "@/lib/admin-auth";
import { invalidateAvailabilityCache } from "@/lib/availability";
import { publishAvailabilityEvent } from "@/lib/availability-events";
import { db } from "@/lib/db";

export const DEFAULT_APPOINTMENTS_PAGE_SIZE = 10;
export const MAX_APPOINTMENTS_PAGE_SIZE = 50;

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const appointmentStatusFilterSchema = z.enum([
  "ALL",
  "BOOKED",
  "CANCELLED",
  "COMPLETED",
]);

export const appointmentSortSchema = z.enum([
  "createdAt_desc",
  "createdAt_asc",
  "startsAt_desc",
  "startsAt_asc",
]);

export const adminAppointmentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_APPOINTMENTS_PAGE_SIZE)
    .default(DEFAULT_APPOINTMENTS_PAGE_SIZE),
  q: z.string().trim().max(100).optional().default(""),
  serviceId: z.string().trim().max(128).optional().default(""),
  dateFrom: z
    .string()
    .trim()
    .regex(DATE_ONLY_REGEX, "Invalid dateFrom format (YYYY-MM-DD).")
    .optional()
    .or(z.literal("")),
  dateTo: z
    .string()
    .trim()
    .regex(DATE_ONLY_REGEX, "Invalid dateTo format (YYYY-MM-DD).")
    .optional()
    .or(z.literal("")),
  status: appointmentStatusFilterSchema.default("ALL"),
  sort: appointmentSortSchema.default("createdAt_desc"),
});

export type AdminAppointmentsQuery = z.infer<
  typeof adminAppointmentsQuerySchema
>;

export type AdminAppointmentItem = {
  id: string;
  customerName: string;
  customerEmail: string;
  status: "BOOKED" | "CANCELLED" | "COMPLETED";
  cancelledAt: string | null;
  createdAt: string;
  slotId: string;
  startsAt: string;
  endsAt: string;
  serviceId: string;
  serviceName: string;
  durationMinutes: number;
};

export type AdminAppointmentsListResult = {
  appointments: AdminAppointmentItem[];
  services: Array<{ id: string; name: string }>;
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  filters: AdminAppointmentsQuery;
};

function parseUtcDayStart(dateStr: string): Date | null {
  if (!DATE_ONLY_REGEX.test(dateStr)) return null;
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
}

export function buildAdminAppointmentsWhere(
  query: AdminAppointmentsQuery,
): Prisma.BookingWhereInput {
  const where: Prisma.BookingWhereInput = {};

  if (query.status !== "ALL") {
    where.status = query.status;
  }

  if (query.q.length > 0) {
    where.OR = [
      { customerName: { contains: query.q, mode: "insensitive" } },
      { customerEmail: { contains: query.q, mode: "insensitive" } },
    ];
  }

  const slotWhere: Prisma.SlotWhereInput = {};
  if (query.serviceId.length > 0) {
    slotWhere.serviceId = query.serviceId;
  }

  const startsAtFilter: Prisma.DateTimeFilter = {};
  if (query.dateFrom) {
    const start = parseUtcDayStart(query.dateFrom);
    if (start) startsAtFilter.gte = start;
  }
  if (query.dateTo) {
    const endDayStart = parseUtcDayStart(query.dateTo);
    if (endDayStart) {
      startsAtFilter.lt = new Date(endDayStart.getTime() + 24 * 60 * 60 * 1000);
    }
  }
  if (startsAtFilter.gte || startsAtFilter.lt) {
    slotWhere.startsAt = startsAtFilter;
  }

  if (Object.keys(slotWhere).length > 0) {
    where.slot = slotWhere;
  }

  return where;
}

export function buildAdminAppointmentsOrderBy(
  sort: AdminAppointmentsQuery["sort"],
): Prisma.BookingOrderByWithRelationInput[] {
  switch (sort) {
    case "createdAt_asc":
      return [{ createdAt: "asc" }, { id: "asc" }];
    case "startsAt_asc":
      return [{ slot: { startsAt: "asc" } }, { id: "asc" }];
    case "startsAt_desc":
      return [{ slot: { startsAt: "desc" } }, { id: "desc" }];
    case "createdAt_desc":
    default:
      return [{ createdAt: "desc" }, { id: "desc" }];
  }
}

export type ListAdminAppointmentsDeps = {
  countBookings: (where: Prisma.BookingWhereInput) => Promise<number>;
  findBookings: (args: {
    where: Prisma.BookingWhereInput;
    orderBy: Prisma.BookingOrderByWithRelationInput[];
    skip: number;
    take: number;
  }) => Promise<
    Array<{
      id: string;
      customerName: string;
      customerEmail: string;
      status: "BOOKED" | "CANCELLED" | "COMPLETED";
      cancelledAt: Date | null;
      createdAt: Date;
      slot: {
        id: string;
        startsAt: Date;
        endsAt: Date;
        service: {
          id: string;
          name: string;
          durationMinutes: number;
        };
      };
    }>
  >;
  findServices: () => Promise<Array<{ id: string; name: string }>>;
};

const defaultListDeps: ListAdminAppointmentsDeps = {
  countBookings: (where) => db.booking.count({ where }),
  findBookings: ({ where, orderBy, skip, take }) =>
    db.booking.findMany({
      where,
      orderBy,
      skip,
      take,
      select: {
        id: true,
        customerName: true,
        customerEmail: true,
        status: true,
        cancelledAt: true,
        createdAt: true,
        slot: {
          select: {
            id: true,
            startsAt: true,
            endsAt: true,
            service: {
              select: {
                id: true,
                name: true,
                durationMinutes: true,
              },
            },
          },
        },
      },
    }),
  findServices: () =>
    db.service.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
};

/**
 * Normalizes raw query/searchParams into a validated AdminAppointmentsQuery,
 * falling back safely to defaults on invalid parameters.
 */
export function parseAdminAppointmentsQuery(
  raw: Record<string, string | string[] | undefined>,
): AdminAppointmentsQuery {
  const pick = (key: string): string | undefined => {
    const val = raw[key];
    return Array.isArray(val) ? val[0] : val;
  };

  const defaults = adminAppointmentsQuerySchema.parse({});
  const shape = adminAppointmentsQuerySchema.shape;

  const page = shape.page.safeParse(pick("page"));
  const pageSize = shape.pageSize.safeParse(pick("pageSize"));
  const q = shape.q.safeParse(pick("q"));
  const serviceId = shape.serviceId.safeParse(pick("serviceId"));
  const dateFrom = shape.dateFrom.safeParse(pick("dateFrom"));
  const dateTo = shape.dateTo.safeParse(pick("dateTo"));
  const status = shape.status.safeParse(pick("status"));
  const sort = shape.sort.safeParse(pick("sort"));

  return {
    page: page.success ? page.data : defaults.page,
    pageSize: pageSize.success ? pageSize.data : defaults.pageSize,
    q: q.success ? q.data : defaults.q,
    serviceId: serviceId.success ? serviceId.data : defaults.serviceId,
    dateFrom: dateFrom.success ? dateFrom.data : defaults.dateFrom,
    dateTo: dateTo.success ? dateTo.data : defaults.dateTo,
    status: status.success ? status.data : defaults.status,
    sort: sort.success ? sort.data : defaults.sort,
  };
}

/**
 * Lists appointments with server-side search, filtering, sorting, and pagination.
 * Callers must verify an active admin session before invoking.
 */
export async function listAdminAppointments(
  query: AdminAppointmentsQuery,
  deps: Partial<ListAdminAppointmentsDeps> = {},
): Promise<AdminAppointmentsListResult> {
  const resolved: ListAdminAppointmentsDeps = {
    ...defaultListDeps,
    ...deps,
  };

  const where = buildAdminAppointmentsWhere(query);
  const orderBy = buildAdminAppointmentsOrderBy(query.sort);
  const skip = (query.page - 1) * query.pageSize;

  const [total, rawBookings, services] = await Promise.all([
    resolved.countBookings(where),
    resolved.findBookings({
      where,
      orderBy,
      skip,
      take: query.pageSize,
    }),
    resolved.findServices(),
  ]);

  const totalPages = Math.max(1, Math.ceil(total / query.pageSize));

  return {
    appointments: rawBookings.map((b) => ({
      id: b.id,
      customerName: b.customerName,
      customerEmail: b.customerEmail,
      status: b.status,
      cancelledAt: b.cancelledAt ? b.cancelledAt.toISOString() : null,
      createdAt: b.createdAt.toISOString(),
      slotId: b.slot.id,
      startsAt: b.slot.startsAt.toISOString(),
      endsAt: b.slot.endsAt.toISOString(),
      serviceId: b.slot.service.id,
      serviceName: b.slot.service.name,
      durationMinutes: b.slot.service.durationMinutes,
    })),
    services,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages,
    },
    filters: query,
  };
}

export const cancelBookingIdSchema = z
  .string()
  .trim()
  .min(1, "Appointment ID is required.")
  .max(128, "Invalid appointment ID.");

export type CancelAppointmentResult =
  | {
      ok: true;
      bookingId: string;
      slotId: string;
      cancelledAt: string;
    }
  | {
      ok: false;
      code:
        | "VALIDATION_ERROR"
        | "NOT_FOUND"
        | "ALREADY_CANCELLED"
        | "CANNOT_CANCEL_COMPLETED";
      error: string;
    };

export type CancelTxClient = {
  booking: {
    updateMany(args: {
      where: { id: string; status: "BOOKED" };
      data: { status: "CANCELLED"; cancelledAt: Date };
    }): Promise<{ count: number }>;
    findUnique(args: {
      where: { id: string };
      select: { status?: boolean; slotId?: boolean };
    }): Promise<{ status?: "BOOKED" | "CANCELLED" | "COMPLETED"; slotId?: string } | null>;
  };
};

export type CancelAdminAppointmentDeps = {
  now: () => Date;
  runTransaction: <T>(fn: (tx: CancelTxClient) => Promise<T>) => Promise<T>;
  invalidateCache: () => Promise<void>;
  publishSlotReleased: (slotId: string) => Promise<string | null>;
};

const defaultCancelDeps: CancelAdminAppointmentDeps = {
  now: () => new Date(),
  runTransaction: (fn) => db.$transaction((tx) => fn(tx as unknown as CancelTxClient)),
  invalidateCache: () => invalidateAvailabilityCache(),
  publishSlotReleased: (slotId) => publishAvailabilityEvent(slotId, "slot_released"),
};

/**
 * Cancels a BOOKED appointment inside an atomic database transaction,
 * preserving booking history and releasing the slot for rebooking.
 * Cache invalidation and SSE publishing run only after the transaction commits.
 */
export async function cancelAdminAppointment(
  rawBookingId: unknown,
  deps: Partial<CancelAdminAppointmentDeps> = {},
): Promise<CancelAppointmentResult> {
  const parsedId = cancelBookingIdSchema.safeParse(rawBookingId);
  if (!parsedId.success) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      error: "Invalid appointment ID.",
    };
  }

  const bookingId = parsedId.data;
  const resolved: CancelAdminAppointmentDeps = {
    ...defaultCancelDeps,
    ...deps,
  };
  const cancelledAt = resolved.now();

  const txResult = await resolved.runTransaction<CancelAppointmentResult>(
    async (tx) => {
      const updated = await tx.booking.updateMany({
        where: { id: bookingId, status: "BOOKED" },
        data: { status: "CANCELLED", cancelledAt },
      });

      if (updated.count === 1) {
        const record = await tx.booking.findUnique({
          where: { id: bookingId },
          select: { slotId: true },
        });
        if (!record?.slotId) {
          throw new Error("Cancelled booking is missing slotId.");
        }
        return {
          ok: true,
          bookingId,
          slotId: record.slotId,
          cancelledAt: cancelledAt.toISOString(),
        };
      }

      const existing = await tx.booking.findUnique({
        where: { id: bookingId },
        select: { status: true },
      });

      if (!existing) {
        return {
          ok: false,
          code: "NOT_FOUND",
          error: "Appointment not found.",
        };
      }

      if (existing.status === "CANCELLED") {
        return {
          ok: false,
          code: "ALREADY_CANCELLED",
          error: "This appointment has already been cancelled.",
        };
      }

      return {
        ok: false,
        code: "CANNOT_CANCEL_COMPLETED",
        error: "Completed appointments cannot be cancelled.",
      };
    },
  );

  if (!txResult.ok) {
    return txResult;
  }

  // Only invalidate cache and publish SSE after the DB transaction commits.
  // Never fail a committed cancellation if Redis is unavailable.
  await Promise.allSettled([
    resolved.invalidateCache(),
    resolved.publishSlotReleased(txResult.slotId),
  ]);

  return txResult;
}

export type CancelRouteDeps = {
  getSession: (request: Request) => Promise<AdminSession | null>;
  cancelAppointment: (bookingId: string) => Promise<CancelAppointmentResult>;
};

const defaultCancelRouteDeps: CancelRouteDeps = {
  getSession: (request) => getAdminSessionFromRequest(request),
  cancelAppointment: (bookingId) => cancelAdminAppointment(bookingId),
};

/**
 * Handles POST /api/admin/appointments/[id]/cancel with strict admin auth.
 */
export async function handleAdminCancelAppointmentPost(
  request: Request,
  bookingId: string,
  deps: Partial<CancelRouteDeps> = {},
): Promise<NextResponse> {
  const resolved: CancelRouteDeps = {
    ...defaultCancelRouteDeps,
    ...deps,
  };

  const session = await resolved.getSession(request);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const result = await resolved.cancelAppointment(bookingId);
  if (result.ok) {
    return NextResponse.json(result, { status: 200 });
  }

  const statusByCode: Record<
    Exclude<CancelAppointmentResult, { ok: true }>["code"],
    number
  > = {
    VALIDATION_ERROR: 400,
    NOT_FOUND: 404,
    ALREADY_CANCELLED: 409,
    CANNOT_CANCEL_COMPLETED: 409,
  };

  return NextResponse.json(
    { error: result.error, code: result.code },
    { status: statusByCode[result.code] },
  );
}
