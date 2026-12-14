import { Redis } from "@upstash/redis";

// In development, Next.js hot-reloads files often. Storing the client on
// `globalThis` preserves a single instance across reloads.
const globalForRedis = globalThis as unknown as {
  redis: Redis | undefined;
};

function createRedisClient(): Redis {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (!url) {
    throw new Error(
      "UPSTASH_REDIS_REST_URL is not set in environment variables."
    );
  }

  if (!token) {
    throw new Error(
      "UPSTASH_REDIS_REST_TOKEN is not set in environment variables."
    );
  }

  return new Redis({ url, token });
}

/**
 * Returns a reusable Upstash Redis client, initialized lazily on first use.
 */
export function getRedis(): Redis {
  if (!globalForRedis.redis) {
    globalForRedis.redis = createRedisClient();
  }
  return globalForRedis.redis;
}
