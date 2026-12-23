import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve("src"),
      "server-only": path.resolve("test/empty.ts"),
    },
  },
  test: { include: ["test/**/*.test.ts"] },
});
