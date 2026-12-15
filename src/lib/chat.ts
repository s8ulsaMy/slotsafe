import { createGoogleGenerativeAI } from "@ai-sdk/google";
import {
  APICallError,
  LoadAPIKeyError,
  convertToModelMessages,
  stepCountIs,
  streamText,
  type UIMessage,
} from "ai";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createAiTools } from "@/lib/ai-tools";
import {
  getBookingProposalStatus,
  type ProposalStatusResult,
} from "@/lib/booking-proposal";
import {
  buildSessionCookieHeader,
  generateSessionId,
  getSessionIdFromRequest,
} from "@/lib/session";

export const CHAT_MODEL = "gemini-3.5-flash-lite" as const;
export const MAX_CHAT_MESSAGES = 40;
export const MAX_MESSAGE_CHARS = 2000;
export const MAX_CONVERSATION_CHARS = 20_000;

const chatMessagePartSchema = z.union([
  z
    .object({
      type: z.literal("text"),
      text: z.string(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("step-start"),
    })
    .passthrough(),
  z
    .object({
      type: z
        .string()
        .regex(
          /^tool-(get_availability|propose_booking|get_proposal_status)$/,
        ),
    })
    .passthrough(),
]);

const chatMessageSchema = z
  .object({
    id: z.string().optional(),
    role: z.enum(["user", "assistant"]),
    parts: z.array(chatMessagePartSchema).min(1),
  })
  .passthrough();

export const chatRequestSchema = z.object({
  messages: z
    .array(chatMessageSchema)
    .min(1, "At least one message is required.")
    .max(
      MAX_CHAT_MESSAGES,
      `Conversation cannot exceed ${MAX_CHAT_MESSAGES} messages.`,
    ),
});

function extractTextLength(
  messages: z.infer<typeof chatRequestSchema>["messages"],
): { totalChars: number; maxSingleMessageChars: number; lastUserText: string } {
  let totalChars = 0;
  let maxSingleMessageChars = 0;
  let lastUserText = "";

  for (const msg of messages) {
    let msgChars = 0;
    let msgText = "";
    for (const part of msg.parts) {
      if (part.type === "text" && typeof part.text === "string") {
        msgChars += part.text.length;
        msgText += part.text;
      }
    }
    totalChars += msgChars;
    if (msgChars > maxSingleMessageChars) {
      maxSingleMessageChars = msgChars;
    }
    if (msg.role === "user") {
      lastUserText = msgText.trim();
    }
  }

  return { totalChars, maxSingleMessageChars, lastUserText };
}

export type VerifiedProposalSummary = {
  proposalId: string;
  status: "pending" | "confirmed" | "expired" | "failed" | "cancelled" | "unknown";
  serviceName?: string;
  startTime?: string;
  timezone?: string;
};

/**
 * Extracts unique proposal IDs from prior `tool-propose_booking` outputs in
 * the conversation without trusting any client-supplied status fields.
 */
export function extractProposalIdsFromMessages(
  messages: z.infer<typeof chatRequestSchema>["messages"],
): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];

  for (const msg of messages) {
    for (const part of msg.parts) {
      if (part.type !== "tool-propose_booking") continue;
      const output = (part as { output?: unknown }).output;
      if (!output || typeof output !== "object") continue;
      const proposal = (output as { proposal?: unknown }).proposal;
      if (!proposal || typeof proposal !== "object") continue;
      const id = (proposal as { id?: unknown }).id;
      if (typeof id === "string" && id.trim() && !seen.has(id.trim())) {
        seen.add(id.trim());
        ids.push(id.trim());
      }
    }
  }

  return ids;
}

export function buildSystemPrompt(
  todayUtc: string,
  verifiedProposals: VerifiedProposalSummary[] = [],
): string {
  const lines = [
    "You are SlotSafe's appointment booking assistant.",
    `Current UTC date reference: ${todayUtc}.`,
    "",
    "Strict rules:",
    "1. You ONLY have three tools: `get_availability` (read-only), `propose_booking` (creates a pending proposal only), and `get_proposal_status` (read-only).",
    "2. Never invent service IDs, slot IDs, dates, or times. Always call `get_availability` for real slots.",
    "3. NEVER assume a business or customer timezone. If the customer has not explicitly provided an IANA timezone (e.g. 'America/New_York', 'Asia/Kolkata', 'UTC'), ask them for their IANA timezone before calling `get_availability` or `propose_booking`.",
    "4. To propose a booking, you need a specific available slot from `get_availability`, the customer's full name, email address, and explicit IANA timezone.",
    "5. `propose_booking` does NOT confirm or book the appointment, and typing 'Confirm' in chat does NOT confirm a booking. You may tell the customer their appointment is confirmed ONLY when the server-verified proposal status is `confirmed`. If the status is `pending`, tell them to click the Confirm Booking button on the proposal card. If the status is `expired`, `failed`, `cancelled`, or `unknown`, never claim the booking is confirmed or pending.",
    "6. Keep responses concise, helpful, and factual.",
  ];

  if (verifiedProposals.length > 0) {
    lines.push(
      "",
      "Server-verified proposal statuses for this session (authoritative over earlier tool outputs in chat history):",
    );
    for (const item of verifiedProposals) {
      const details = [
        item.serviceName ? `service=${item.serviceName}` : null,
        item.startTime ? `startTime=${item.startTime}` : null,
        item.timezone ? `timezone=${item.timezone}` : null,
      ]
        .filter(Boolean)
        .join(", ");
      lines.push(
        `- proposalId=${item.proposalId}: status=${item.status}${details ? ` (${details})` : ""}`,
      );
    }
  }

  return lines.join("\n");
}

export type ChatHandlerDeps = {
  getApiKey: () => string | undefined;
  now: () => Date;
  getProposalStatus?: (
    proposalId: string,
    sessionId: string,
  ) => Promise<ProposalStatusResult>;
  createStreamResponse: (params: {
    apiKey: string;
    sessionId: string;
    messages: UIMessage[];
    todayUtc: string;
    verifiedProposals: VerifiedProposalSummary[];
  }) => Promise<Response>;
};

const defaultDeps: ChatHandlerDeps = {
  getApiKey: () => process.env.GEMINI_API_KEY?.trim(),
  now: () => new Date(),
  getProposalStatus: (proposalId, sessionId) =>
    getBookingProposalStatus({ proposalId }, sessionId),
  async createStreamResponse({
    apiKey,
    sessionId,
    messages,
    todayUtc,
    verifiedProposals,
  }) {
    const google = createGoogleGenerativeAI({ apiKey });
    const tools = createAiTools({ sessionId });
    const modelMessages = await convertToModelMessages(messages, { tools });

    const result = streamText({
      model: google(CHAT_MODEL),
      system: buildSystemPrompt(todayUtc, verifiedProposals),
      messages: modelMessages,
      tools,
      stopWhen: stepCountIs(5),
    });

    return result.toUIMessageStreamResponse({
      onError: () =>
        "The AI assistant encountered a temporary error. Please try again.",
    });
  },
};

export async function handleChatPost(
  request: Request,
  deps: ChatHandlerDeps = defaultDeps,
): Promise<Response> {
  const existingSessionId = getSessionIdFromRequest(request);
  const isNewSession = existingSessionId === null;
  const sessionId = existingSessionId ?? generateSessionId();

  const attachCookieIfNew = (response: Response): Response => {
    if (isNewSession) {
      response.headers.append("Set-Cookie", buildSessionCookieHeader(sessionId));
    }
    return response;
  };

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return attachCookieIfNew(
      NextResponse.json(
        { ok: false, error: "Invalid JSON request body." },
        { status: 400 },
      ),
    );
  }

  const parsed = chatRequestSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return attachCookieIfNew(
      NextResponse.json(
        {
          ok: false,
          error: firstIssue?.message ?? "Invalid chat request.",
        },
        { status: 400 },
      ),
    );
  }

  const { totalChars, maxSingleMessageChars, lastUserText } = extractTextLength(
    parsed.data.messages,
  );

  if (!lastUserText) {
    return attachCookieIfNew(
      NextResponse.json(
        { ok: false, error: "Please enter a message." },
        { status: 400 },
      ),
    );
  }

  if (maxSingleMessageChars > MAX_MESSAGE_CHARS) {
    return attachCookieIfNew(
      NextResponse.json(
        {
          ok: false,
          error: `Message cannot exceed ${MAX_MESSAGE_CHARS} characters.`,
        },
        { status: 400 },
      ),
    );
  }

  if (totalChars > MAX_CONVERSATION_CHARS) {
    return attachCookieIfNew(
      NextResponse.json(
        {
          ok: false,
          error: "Conversation length limit reached. Please start a new chat.",
        },
        { status: 400 },
      ),
    );
  }

  const apiKey = deps.getApiKey();
  if (!apiKey) {
    return attachCookieIfNew(
      NextResponse.json(
        { ok: false, error: "AI assistant is currently unavailable." },
        { status: 503 },
      ),
    );
  }

  try {
    const todayUtc = deps.now().toISOString().slice(0, 10);
    const proposalIds = extractProposalIdsFromMessages(parsed.data.messages);
    const lookupStatus =
      deps.getProposalStatus ?? defaultDeps.getProposalStatus!;

    const verifiedProposals: VerifiedProposalSummary[] = await Promise.all(
      proposalIds.map(async (proposalId): Promise<VerifiedProposalSummary> => {
        try {
          const statusResult = await lookupStatus(proposalId, sessionId);
          if (!statusResult.ok) {
            return { proposalId, status: "unknown" };
          }
          return {
            proposalId,
            status: statusResult.status,
            serviceName: statusResult.serviceName,
            startTime: statusResult.startTime,
            timezone: statusResult.timezone,
          };
        } catch {
          return { proposalId, status: "unknown" };
        }
      }),
    );

    const response = await deps.createStreamResponse({
      apiKey,
      sessionId,
      messages: parsed.data.messages as unknown as UIMessage[],
      todayUtc,
      verifiedProposals,
    });
    return attachCookieIfNew(response);
  } catch (error) {
    if (LoadAPIKeyError.isInstance(error)) {
      return attachCookieIfNew(
        NextResponse.json(
          { ok: false, error: "AI assistant is currently unavailable." },
          { status: 503 },
        ),
      );
    }

    if (APICallError.isInstance(error)) {
      const status = error.statusCode === 429 ? 429 : 502;
      console.error("Chat API provider error:", {
        statusCode: error.statusCode ?? null,
      });
      return attachCookieIfNew(
        NextResponse.json(
          {
            ok: false,
            error:
              status === 429
                ? "AI assistant is temporarily rate-limited. Please try again shortly."
                : "AI assistant is temporarily unavailable. Please try again.",
          },
          { status },
        ),
      );
    }

    console.error("Unexpected error in POST /api/chat:", {
      name: error instanceof Error ? error.name : "UnknownError",
    });
    return attachCookieIfNew(
      NextResponse.json(
        { ok: false, error: "Unexpected error in AI assistant." },
        { status: 500 },
      ),
    );
  }
}
