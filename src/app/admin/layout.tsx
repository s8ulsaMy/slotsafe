import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Admin | SlotSafe",
  description: "SlotSafe business owner administration",
};

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
