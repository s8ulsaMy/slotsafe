import { Suspense } from "react";
import { requireAdminSession } from "@/lib/admin-server";
import {
  getAdminDashboardData,
  type AdminDashboardData,
} from "@/lib/admin-dashboard";
import { AdminDashboardShell } from "@/components/admin/AdminDashboardShell";

async function AdminDashboardContent() {
  const session = await requireAdminSession();

  let dashboardData: AdminDashboardData | null = null;
  let loadError: string | null = null;

  try {
    dashboardData = await getAdminDashboardData();
  } catch {
    loadError =
      "Unable to load appointment statistics right now. Please try again shortly.";
  }

  return (
    <AdminDashboardShell
      adminEmail={session.email}
      dashboardData={dashboardData}
      loadError={loadError}
    />
  );
}

function AdminDashboardSkeleton() {
  return (
    <div className="flex min-h-screen flex-col bg-zinc-50 text-zinc-900 md:flex-row">
      <aside className="w-full border-b border-zinc-200 bg-white p-5 md:w-64 md:shrink-0 md:border-b-0 md:border-r">
        <div className="h-6 w-28 animate-pulse rounded bg-zinc-200" />
        <div className="mt-6 space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <div
              key={i}
              className="h-10 w-full animate-pulse rounded-xl bg-zinc-100"
            />
          ))}
        </div>
      </aside>
      <main className="flex-1 px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto max-w-6xl space-y-6">
          <div className="h-12 w-64 animate-pulse rounded-lg bg-zinc-200" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="h-28 animate-pulse rounded-2xl border border-zinc-200 bg-white"
              />
            ))}
          </div>
          <div className="h-64 animate-pulse rounded-2xl border border-zinc-200 bg-white" />
        </div>
      </main>
    </div>
  );
}

export default function AdminPage() {
  return (
    <Suspense fallback={<AdminDashboardSkeleton />}>
      <AdminDashboardContent />
    </Suspense>
  );
}
