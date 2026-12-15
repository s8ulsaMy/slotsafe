import { handleChatPost } from "@/lib/chat";

export async function POST(request: Request) {
  return handleChatPost(request);
}
