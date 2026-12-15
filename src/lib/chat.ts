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
      type: z.string().regex(/^tool-(get_availability|propose_booking)$/),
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

function buildSystemPrompt(todayUtc: string): string {
  return [
    "You are SlotSafe's appointment booking assistant.",
    `Current UTC date reference: ${todayUtc}.`,
    "",
    "Strict rules:",
    "1. You ONLY have two tools: `get_availability` (read-only) and `propose_booking` (creates a pending proposal only).",
    "2. Never invent service IDs, slot IDs, dates, or times. Always call `get_availability` for real slots.",
    "3. NEVER assume a business or customer timezone. If the customer has not explicitly provided an IANA timezone (e.g. 'America/New_York', 'Asia/Kolkata', 'UTC'), ask them for their IANA timezone before calling `get_availability` or `propose_booking`.",
    "4. To propose a booking, you need a specific available slot from `get_availability`, the customer's full name, email address, and explicit IANA timezone.",
    "5. `propose_booking` does NOT confirm or book the appointment. Never tell or imply to the customer that their appointment is booked or confirmed. Tell them to review the confirmation card and click the Confirm button to finalize the booking.",
    "6. Keep responses concise, helpful, and factual.",
  ].join("\n");
}

export type ChatHandlerDeps = {
  getApiKey: () => string | undefined;
  now: () => Date;
  createStreamResponse: (params: {
    apiKey: string;
    sessionId: string;
    messages: UIMessage[];
    todayUtc: string;
  }) => Promise<Response>;
};

const defaultDeps: ChatHandlerDeps = {
  getApiKey: () => process.env.GEMINI_API_KEY?.trim(),
  now: () => new Date(),
  async createStreamResponse({ apiKey, sessionId, messages, todayUtc }) {
    const google = createGoogleGenerativeAI({ apiKey });
    const tools = createAiTools({ sessionId });
    const modelMessages = await convertToModelMessages(messages, { tools });

    const result = streamText({
      model: google(CHAT_MODEL),
      system: buildSystemPrompt(todayUtc),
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
    const response = await deps.createStreamResponse({
      apiKey,
      sessionId,
      messages: parsed.data.messages as unknown as UIMessage[],
      todayUtc,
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
