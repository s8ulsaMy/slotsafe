import { db } from "@/lib/db";

export const RECENT_APPOINTMENTS_LIMIT = 10;

export type AdminDashboardMetrics = {
  totalAppointments: number;
  todaysAppointments: number;
  upcomingAppointments: number;
  pastAppointments: number;
  /**
   * Actual count of bookings with status = CANCELLED.
   */
  cancelledAppointments: number;
};

export type RecentAppointmentItem = {
  id: string;
  customerName: string;
  customerEmail: string;
  serviceName: string;
  startsAt: string;
  endsAt: string;
  createdAt: string;
};

export type AdminDashboardData = {
  metrics: AdminDashboardMetrics;
  recentAppointments: RecentAppointmentItem[];
  generatedAt: string;
};

type BookingCountArgs = {
  where?: {
    status?: "BOOKED" | "CANCELLED" | "COMPLETED";
    slot?: {
      startsAt?: { gte?: Date; lt?: Date };
      endsAt?: { lt?: Date };
    };
  };
};

type RawRecentBooking = {
  id: string;
  customerName: string;
  customerEmail: string;
  createdAt: Date;
  slot: {
    startsAt: Date;
    endsAt: Date;
    service: {
      name: string;
    };
  };
};

export type AdminDashboardDeps = {
  now: () => Date;
  countBookings: (args?: BookingCountArgs) => Promise<number>;
  findRecentBookings: (limit: number) => Promise<RawRecentBooking[]>;
};

const defaultDeps: AdminDashboardDeps = {
  now: () => new Date(),
  countBookings: (args) => db.booking.count(args),
  findRecentBookings: (limit) =>
    db.booking.findMany({
      take: limit,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        customerName: true,
        customerEmail: true,
        createdAt: true,
        slot: {
          select: {
            startsAt: true,
            endsAt: true,
            service: {
              select: {
                name: true,
              },
            },
          },
        },
      },
    }),
};

/**
 * Returns the UTC day boundaries [startOfTodayUtc, startOfTomorrowUtc) for a given Date.
 */
export function getUtcDayBounds(referenceDate: Date): {
  startOfDay: Date;
  endOfDay: Date;
} {
  const startOfDay = new Date(
    Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate(),
      0,
      0,
      0,
      0,
    ),
  );
  const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);
  return { startOfDay, endOfDay };
}

/**
 * Fetches server-side dashboard KPIs and recent appointments from PostgreSQL.
 * Callers must verify an active admin session before invoking this function.
 */
export async function getAdminDashboardData(
  deps: Partial<AdminDashboardDeps> = {},
): Promise<AdminDashboardData> {
  const resolvedDeps: AdminDashboardDeps = {
    ...defaultDeps,
    ...deps,
  };

  const now = resolvedDeps.now();
  const { startOfDay, endOfDay } = getUtcDayBounds(now);

  const [
    totalAppointments,
    todaysAppointments,
    upcomingAppointments,
    pastAppointments,
    cancelledAppointments,
    rawRecent,
  ] = await Promise.all([
    resolvedDeps.countBookings(),
    resolvedDeps.countBookings({
      where: {
        slot: {
          startsAt: { gte: startOfDay, lt: endOfDay },
        },
      },
    }),
    resolvedDeps.countBookings({
      where: {
        slot: {
          startsAt: { gte: now },
        },
      },
    }),
    resolvedDeps.countBookings({
      where: {
        slot: {
          endsAt: { lt: now },
        },
      },
    }),
    resolvedDeps.countBookings({
      where: {
        status: "CANCELLED",
      },
    }),
    resolvedDeps.findRecentBookings(RECENT_APPOINTMENTS_LIMIT),
  ]);

  return {
    metrics: {
      totalAppointments,
      todaysAppointments,
      upcomingAppointments,
      pastAppointments,
      cancelledAppointments,
    },
    recentAppointments: rawRecent.map((booking) => ({
      id: booking.id,
      customerName: booking.customerName,
      customerEmail: booking.customerEmail,
      serviceName: booking.slot.service.name,
      startsAt: booking.slot.startsAt.toISOString(),
      endsAt: booking.slot.endsAt.toISOString(),
      createdAt: booking.createdAt.toISOString(),
    })),
    generatedAt: now.toISOString(),
  };
}
