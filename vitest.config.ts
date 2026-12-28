import { defineConfig } from "vitest/config";

const nullDevice = process.platform === "win32" ? "NUL" : "/dev/null";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    env: {
      // Prevent host ~/.gitconfig (commit.gpgsign, core.fsmonitor) and /etc/gitconfig
      // from leaking into temporary git repositories created by tests.
      GIT_CONFIG_GLOBAL: nullDevice,
      GIT_CONFIG_NOSYSTEM: "1",
    },
  },
});
