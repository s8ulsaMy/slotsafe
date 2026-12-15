import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getAdminSession } from "@/lib/admin-server";
import { AdminLoginForm } from "@/components/admin/AdminLoginForm";

async function AdminLoginContent() {
  const session = await getAdminSession();
  if (session) {
    redirect("/admin");
  }

  return <AdminLoginForm />;
}

export default function AdminLoginPage() {
  return (
    <main className="flex flex-1 items-center justify-center bg-zinc-50 px-4 py-12 text-zinc-900 sm:px-6">
      <Suspense
        fallback={
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-8 text-center text-sm text-zinc-500 shadow-sm">
            Loading sign-in...
          </div>
        }
      >
        <AdminLoginContent />
      </Suspense>
    </main>
  );
}
