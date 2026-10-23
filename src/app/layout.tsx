// Language: TypeScript (React) — root layout
import type { Metadata, Viewport } from "next";
import { Toaster } from "sonner";
import { PwaRegister } from "@/components/pwa-register";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Sanqo Expense — Smarter expenses. Less paperwork.", template: "%s · Sanqo Expense" },
  description: "Expense management for growing teams in any industry: receipts, approvals, mileage, reimbursements and budgets.",
  applicationName: "Sanqo Expense",
  appleWebApp: { capable: true, title: "Sanqo Expense", statusBarStyle: "default" },
  icons: {
    icon: [{ url: "/icons/favicon-32.png", sizes: "32x32" }, { url: "/icons/icon.svg", type: "image/svg+xml" }],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: "#5C0017",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en-GB" className="h-full antialiased">
      <body className="min-h-full">
        <a href="#main" className="skip-link">Skip to main content</a>
        {children}
        <Toaster position="top-center" richColors closeButton />
        <PwaRegister />
      </body>
    </html>
  );
}
