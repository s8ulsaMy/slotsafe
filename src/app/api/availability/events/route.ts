import {
  AVAILABILITY_STREAM_KEY,
  compareStreamIds,
  parseAvailabilityStreamFields,
} from "@/lib/availability-events";
import { getRedis } from "@/lib/redis";

const POLL_INTERVAL_MS = 1500;
const HEARTBEAT_INTERVAL_MS = 15_000;
const MAX_CONNECTION_DURATION_MS = 55_000;
const STREAM_ID_REGEX = /^\d+-\d+$/;

function waitForIntervalOrAbort(
  ms: number,
  signal: AbortSignal,
  isClosed: () => boolean
): Promise<void> {
  if (signal.aborted || isClosed()) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };

    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function GET(request: Request) {
  let redis;
  try {
    redis = getRedis();
  } catch {
    console.warn("SSE unavailable: Redis client could not be initialized.");
    return new Response("Real-time stream unavailable.", { status: 503 });
  }

  const encoder = new TextEncoder();
  const signal = request.signal;
  const lastEventId = request.headers.get("last-event-id")?.trim() ?? "";

  let closed = false;
  let cursor = "0-0";
  let needsResync = false;

  try {
    if (lastEventId && STREAM_ID_REGEX.test(lastEventId)) {
      cursor = lastEventId;
      // If the stream was trimmed past the client's Last-Event-ID, tell the
      // client to resync from the authoritative availability endpoint.
      const oldestEntries = await redis.xrange(
        AVAILABILITY_STREAM_KEY,
        "-",
        "+",
        1
      );
      const oldestId = Object.keys(oldestEntries)[0];
      if (oldestId && compareStreamIds(oldestId, lastEventId) > 0) {
        needsResync = true;
      }
    } else {
      const latestEntries = await redis.xrevrange(
        AVAILABILITY_STREAM_KEY,
        "+",
        "-",
        1
      );
      cursor = Object.keys(latestEntries)[0] ?? "0-0";
    }
  } catch {
    console.warn("SSE initialization failed; closing connection.");
    return new Response("Real-time stream unavailable.", { status: 503 });
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const safeEnqueue = (chunk: string) => {
        if (closed || signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      const safeClose = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // Controller may already be closed on disconnect.
        }
      };

      const onAbort = () => {
        safeClose();
      };
      signal.addEventListener("abort", onAbort, { once: true });

      const startedAt = Date.now();
      let lastHeartbeatAt = startedAt;

      safeEnqueue("retry: 3000\n: connected\n\n");

      if (needsResync) {
        safeEnqueue(
          `event: availability_resync\ndata: ${JSON.stringify({
            type: "resync",
            reason: "trimmed",
          })}\n\n`
        );
      }

      try {
        while (!closed && !signal.aborted) {
          if (Date.now() - startedAt >= MAX_CONNECTION_DURATION_MS) {
            break;
          }

          const result = await redis.xread(AVAILABILITY_STREAM_KEY, cursor, {
            count: 50,
          });

          if (Array.isArray(result)) {
            for (const streamResult of result) {
              if (!Array.isArray(streamResult) || streamResult.length < 2) {
                continue;
              }
              const entries = streamResult[1];
              if (!Array.isArray(entries)) continue;

              for (const entry of entries) {
                if (!Array.isArray(entry) || entry.length < 2) continue;
                const entryId = entry[0];
                const fields = entry[1];
                if (typeof entryId !== "string") continue;

                cursor = entryId;
                const event = parseAvailabilityStreamFields(fields);
                if (!event) continue;

                safeEnqueue(
                  `id: ${entryId}\nevent: availability\ndata: ${JSON.stringify(
                    event
                  )}\n\n`
                );
              }
            }
          }

          if (closed || signal.aborted) break;

          const now = Date.now();
          if (now - lastHeartbeatAt >= HEARTBEAT_INTERVAL_MS) {
            safeEnqueue(": heartbeat\n\n");
            lastHeartbeatAt = now;
          }

          await waitForIntervalOrAbort(
            POLL_INTERVAL_MS,
            signal,
            () => closed
          );
        }
      } catch {
        console.warn("SSE stream read failed; closing connection.");
      } finally {
        signal.removeEventListener("abort", onAbort);
        safeClose();
      }
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
