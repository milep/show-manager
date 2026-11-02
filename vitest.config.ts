import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": new URL("./web/src", import.meta.url).pathname },
  },
  test: {
    environment: "node",
    setupFiles: ["./scripts/test-context.ts"],
    include: ["test/**/*.test.ts"],
    coverage: {
      reporter: ["text", "html"],
    },
  },
});
