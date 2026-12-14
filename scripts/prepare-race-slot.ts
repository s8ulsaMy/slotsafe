import { config } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";

// Load .env.local first, then fall back to .env if present.
config({ path: ".env.local" });
config();

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is not set.");
}

const adapter = new PrismaPg({ connectionString });
const prisma = new PrismaClient({ adapter });

// Fixed future date reserved exclusively for Phase 3 race-condition testing.
const RACE_TEST_STARTS_AT = new Date("2030-01-01T10:00:00.000Z");

async function main() {
  const service = await prisma.service.findFirst({
    orderBy: { name: "asc" },
    select: { id: true, name: true, durationMinutes: true },
  });

  if (!service) {
    throw new Error(
      "No services found in the database. Run `npm run db:seed` first."
    );
  }

  const endsAt = new Date(
    RACE_TEST_STARTS_AT.getTime() + service.durationMinutes * 60_000
  );

  // Create or reuse the dedicated 2030-01-01 test slot idempotently.
  const slot = await prisma.slot.upsert({
    where: {
      serviceId_startsAt: {
        serviceId: service.id,
        startsAt: RACE_TEST_STARTS_AT,
      },
    },
    update: { endsAt },
    create: {
      serviceId: service.id,
      startsAt: RACE_TEST_STARTS_AT,
      endsAt,
    },
    select: { id: true, startsAt: true },
  });

  // Delete bookings only for this dedicated test slot, never touching customer bookings.
  const deleted = await prisma.booking.deleteMany({
    where: { slotId: slot.id },
  });

  console.log(`Service: ${service.name}`);
  console.log(`Test slot date: ${slot.startsAt.toISOString()}`);
  console.log(`Cleared previous test bookings: ${deleted.count}`);
  console.log(`SLOT_ID=${slot.id}`);
}

main()
  .catch((error) => {
    console.error("Failed to prepare race test slot:", error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
