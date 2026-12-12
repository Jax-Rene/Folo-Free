import { defineConfig } from "@playwright/test"

export default defineConfig({
  testDir: "./tests/self-hosted",
  outputDir: "./test-results",
  timeout: 45000,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:44173",
    serviceWorkers: "block",
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  },
  webServer: {
    command: "vite preview --host 127.0.0.1 --strictPort --port 44173",
    cwd: "..",
    url: "http://127.0.0.1:44173",
    timeout: 30000,
  },
})
