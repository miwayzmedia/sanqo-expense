// Language: TypeScript — Vitest configuration (unit tests)
import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
  },
  resolve: {
    alias: {
      "@": path.resolve(root, "src"),
      // "server-only" throws outside the React Server bundle; it is a no-op for unit tests
      "server-only": path.resolve(root, "tests/unit/server-only-stub.ts"),
    },
  },
});
