import Link from "next/link";

type AdminSidebarProps = {
  adminEmail: string;
  activeNav: "dashboard" | "appointments";
};

type NavItem = {
  key: "dashboard" | "appointments" | "services" | "availability" | "settings";
  label: string;
  href?: string;
  comingSoon?: boolean;
};

const NAV_ITEMS: NavItem[] = [
  { key: "dashboard", label: "Dashboard", href: "/admin" },
  { key: "appointments", label: "Appointments", href: "/admin/appointments" },
  { key: "services", label: "Services", comingSoon: true },
  { key: "availability", label: "Availability", comingSoon: true },
  { key: "settings", label: "Settings", comingSoon: true },
];

export function AdminSidebar({ adminEmail, activeNav }: AdminSidebarProps) {
  return (
    <aside className="flex w-full flex-col border-b border-zinc-200 bg-white md:w-64 md:shrink-0 md:border-b-0 md:border-r">
      <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-4">
        <Link href="/admin" className="flex items-center gap-2">
          <span className="text-lg font-bold tracking-tight text-zinc-900">
            SlotSafe
          </span>
          <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[11px] font-medium text-zinc-700">
            Admin
          </span>
        </Link>
      </div>

      <nav aria-label="Admin navigation" className="flex-1 space-y-1 p-3">
        {NAV_ITEMS.map((item) => {
          const isActive = item.key === activeNav;
          if (item.href) {
            return (
              <Link
                key={item.key}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={`flex items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                  isActive
                    ? "bg-zinc-900 text-white"
                    : "text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900"
                }`}
              >
                <span>{item.label}</span>
              </Link>
            );
          }

          return (
            <div
              key={item.key}
              aria-disabled="true"
              className="flex cursor-not-allowed items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium text-zinc-400"
            >
              <span>{item.label}</span>
              {item.comingSoon && (
                <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[10px] font-medium text-zinc-500">
                  Soon
                </span>
              )}
            </div>
          );
        })}
      </nav>

      <div className="space-y-3 border-t border-zinc-200 p-4">
        <div className="truncate text-xs text-zinc-500" title={adminEmail}>
          Signed in as{" "}
          <span className="font-medium text-zinc-800">{adminEmail}</span>
        </div>

        <form action="/admin/logout" method="POST">
          <button
            type="submit"
            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-800 transition hover:bg-zinc-100"
          >
            Logout
          </button>
        </form>
      </div>
    </aside>
  );
}
