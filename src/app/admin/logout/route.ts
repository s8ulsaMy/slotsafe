import { handleAdminLogout } from "@/lib/admin-auth";

export async function POST(request: Request) {
  return handleAdminLogout(request);
}
