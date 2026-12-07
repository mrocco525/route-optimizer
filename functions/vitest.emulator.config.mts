import { defineConfig } from "vitest/config";

// Tests that need the Firebase emulators. Run them through `firebase emulators:exec`
// (npm run test:rules:emulator, npm run test:integration:emulator), never with plain `npm test`.
export default defineConfig({
  test: {
    include: ["test_emulator/**/*.test.ts"],
    environment: "node",
    // Emulator tests share one Firestore, so run files one after another.
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
