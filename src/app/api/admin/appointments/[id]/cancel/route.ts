import { handleAdminCancelAppointmentPost } from "@/lib/admin-appointments";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return handleAdminCancelAppointmentPost(request, id);
}
