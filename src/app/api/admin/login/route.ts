import { handleAdminLoginPost } from "@/lib/admin-auth";

export async function POST(request: Request) {
  return handleAdminLoginPost(request);
}
