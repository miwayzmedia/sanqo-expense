"use client";
// Language: TypeScript (React)
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { markAllRead } from "./actions";

export function MarkAllRead() {
  const [pending, start] = useTransition();
  const router = useRouter();
  return <Button variant="outline" disabled={pending} onClick={() => start(async () => { await markAllRead(); router.refresh(); })}><CheckCheck /> Mark all as read</Button>;
}
