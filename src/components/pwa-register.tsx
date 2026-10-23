"use client";
// Language: TypeScript (React) — registers the service worker in production builds.
import { useEffect } from "react";

export function PwaRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      /* Registration failures are non-fatal: the app works without offline support. */
    });
  }, []);
  return null;
}
