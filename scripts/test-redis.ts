import { config } from "dotenv";
import { getRedis } from "../src/lib/redis";

// Load .env.local first, then fall back to .env if present.
config({ path: ".env.local" });
config();

async function main() {
  const redis = getRedis();

  const pingResult = await redis.ping();
  if (pingResult !== "PONG") {
    throw new Error(`Unexpected PING response: ${String(pingResult)}`);
  }
  console.log("1. PING succeeded: PONG");

  const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const testKey = `slotsafe:phase4a:test:${uniqueSuffix}`;
  const expectedValue = `ok-${uniqueSuffix}`;

  try {
    await redis.set(testKey, expectedValue, { ex: 60 });
    console.log(`2. Wrote temporary key: ${testKey}`);

    const actualValue = await redis.get<string>(testKey);
    if (actualValue !== expectedValue) {
      throw new Error(
        `Verification failed: expected "${expectedValue}", got "${String(actualValue)}"`
      );
    }
    console.log("3. Read back and verified temporary key value.");
  } finally {
    const deletedCount = await redis.del(testKey);
    console.log(`4. Cleaned up temporary key (deleted: ${deletedCount}).`);
  }

  console.log("Redis connection verification passed.");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Redis connection verification failed:", message);
  process.exit(1);
});
