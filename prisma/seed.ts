import { config } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";

// Load .env.local for local seeding, then fall back to .env if present.
config({ path: ".env.local" });
config();

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is not set.");
}

const adapter = new PrismaPg({ connectionString });
const prisma = new PrismaClient({ adapter });

const SERVICES = [
  { name: "Haircut", durationMinutes: 30 },
  { name: "Consultation", durationMinutes: 45 },
  { name: "Massage", durationMinutes: 60 },
] as const;

async function main() {
  const now = new Date();

  for (const serviceData of SERVICES) {
    // Upsert by unique service name so re-running never creates duplicates.
    const service = await prisma.service.upsert({
      where: { name: serviceData.name },
      update: { durationMinutes: serviceData.durationMinutes },
      create: {
        name: serviceData.name,
        durationMinutes: serviceData.durationMinutes,
      },
    });

    const slotsToCreate: {
      serviceId: string;
      startsAt: Date;
      endsAt: Date;
    }[] = [];

    // Generate hourly slots from 9:00 AM to 5:00 PM for the next 7 days.
    for (let dayOffset = 1; dayOffset <= 7; dayOffset++) {
      for (let hour = 9; hour <= 17; hour++) {
        const startsAt = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate() + dayOffset,
          hour,
          0,
          0,
          0
        );
        const endsAt = new Date(
          startsAt.getTime() + service.durationMinutes * 60_000
        );

        slotsToCreate.push({
          serviceId: service.id,
          startsAt,
          endsAt,
        });
      }
    }

    // skipDuplicates relies on @@unique([serviceId, startsAt]) to stay idempotent.
    await prisma.slot.createMany({
      data: slotsToCreate,
      skipDuplicates: true,
    });
  }

  const [serviceCount, slotCount] = await Promise.all([
    prisma.service.count(),
    prisma.slot.count(),
  ]);

  console.log(`Seed complete: ${serviceCount} services, ${slotCount} slots.`);
}

main()
  .catch((error) => {
    console.error("Seed failed:", error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
