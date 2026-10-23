"use client";
// Language: TypeScript (React) — friendly error boundary for workspace pages
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/misc";
import { TriangleAlert } from "lucide-react";

export default function WorkspaceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error("page_error", error.digest ?? error.message); }, [error]);
  return (
    <EmptyState icon={TriangleAlert} title="Something went wrong"
      action={<Button onClick={reset}>Try again</Button>}>
      We could not load this page. Please try again. If it keeps happening, contact your administrator{error.digest ? ` (reference ${error.digest})` : ""}.
    </EmptyState>
  );
}
