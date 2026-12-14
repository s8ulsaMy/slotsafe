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

async function main() {
  const slotId = process.argv[2]?.trim();

  if (!slotId) {
    console.error(
      "Error: Missing slot ID. Usage: npm run race:count -- <SLOT_ID>"
    );
    process.exitCode = 1;
    return;
  }

  const slot = await prisma.slot.findUnique({
    where: { id: slotId },
    select: {
      id: true,
      startsAt: true,
      service: { select: { name: true } },
    },
  });

  if (!slot) {
    console.error(`Error: Invalid or unknown slot ID "${slotId}".`);
    process.exitCode = 1;
    return;
  }

  const bookingCount = await prisma.booking.count({
    where: { slotId: slot.id },
  });

  console.log(`Slot ID: ${slot.id}`);
  console.log(`Service: ${slot.service.name}`);
  console.log(`Starts At: ${slot.startsAt.toISOString()}`);
  console.log(`Actual PostgreSQL booking count: ${bookingCount}`);
}

main()
  .catch((error) => {
    console.error("Failed to count bookings:", error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
