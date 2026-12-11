import { defineConfig } from "vitest/config";

// The tests drive bash and git through whole factory stages; under full-suite load 5 s is too tight.
export default defineConfig({
  test: { include: ["tests/**/*.test.ts"], testTimeout: 30_000 },
});
