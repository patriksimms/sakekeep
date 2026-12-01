import { generateKeyPairSync, sign } from "node:crypto"

import { defineConfig } from "@playwright/test"

import { testTargetEnvironment } from "./src/test/target.ts"

const port = Number(process.env.SAKEKEEP_E2E_PORT ?? 3000)
const authPort = port + 1
const authBaseUrl = `http://localhost:${authPort}`
const clerkPublishableKey = "pk_test_c2FrZWtlZXAuY2xlcmsuYWNjb3VudHMk"
const clerkSecretKey = "sk_test_sakekeep_ci"

function encodeJson(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}

function createTestClerkConfiguration() {
  if (!process.env.SAKEKEEP_E2E_CLERK_PRIVATE_KEY || !process.env.SAKEKEEP_E2E_CLERK_PUBLIC_KEY) {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    })
    process.env.SAKEKEEP_E2E_CLERK_PRIVATE_KEY = privateKey
    process.env.SAKEKEEP_E2E_CLERK_PUBLIC_KEY = publicKey
  }

  const now = Math.floor(Date.now() / 1000)
  // Clerk only accepts session tokens whose header carries its session-token `cat` value.
  const header = encodeJson({
    alg: "RS256",
    typ: "JWT",
    kid: "sakekeep-e2e",
    cat: "cl_B7d4PD111AAA",
  })
  const payload = encodeJson({
    azp: authBaseUrl,
    exp: now + 60 * 60,
    iat: now,
    nbf: now - 1,
    sid: "sess_sakekeep_e2e",
    sub: "user_sakekeep_e2e",
  })
  const input = `${header}.${payload}`
  const signature = sign("RSA-SHA256", Buffer.from(input), {
    key: process.env.SAKEKEEP_E2E_CLERK_PRIVATE_KEY,
  }).toString("base64url")
  process.env.SAKEKEEP_E2E_AUTH_BASE_URL = authBaseUrl
  process.env.SAKEKEEP_E2E_AUTH_TOKEN = `${input}.${signature}`

  return {
    publicKey: process.env.SAKEKEEP_E2E_CLERK_PUBLIC_KEY,
  }
}

const testClerk = createTestClerkConfiguration()
// Both servers write through the application, so they have to see the same test database and
// bucket the seed prepares. Without this they would use whatever the shell happens to export.
const testTarget = testTargetEnvironment()

export default defineConfig({
  testDir: "./e2e",
  snapshotPathTemplate: "{testDir}/{testFilePath}-snapshots/{arg}{ext}",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["line"], ["html", { open: "never" }]] : "line",
  use: {
    baseURL: `http://localhost:${port}`,
    colorScheme: "light",
    locale: "en-US",
    extraHTTPHeaders: { "Accept-Language": "en-US" },
    trace: "retain-on-failure",
  },
  globalSetup: "./e2e/global-setup.ts",
  // The demo and auth servers are two Vite dev processes for the same project, often next to a
  // developer's own `bun run dev`. Vite refuses that by default, so both pass --bypass-lock.
  webServer: [
    {
      name: "clerk-fixture",
      command: "bun run e2e/fixtures/clerk-backend.ts",
      env: { ...process.env, SAKEKEEP_CLERK_FIXTURE_PORT: String(port + 2) },
      url: `http://127.0.0.1:${port + 2}/health`,
      reuseExistingServer: false,
    },
    {
      name: "demo",
      command: `bunx vite dev --port ${port} --bypass-lock`,
      env: {
        ...process.env,
        ...testTarget,
        VITE_SAKEKEEP_DEMO_MODE: "true",
        // Keep e2e deterministic: no PostHog init and no consent banner, even with a local token.
        VITE_POSTHOG_PROJECT_TOKEN: "",
      },
      url: `http://localhost:${port}/api/health`,
      // Never reuse a server someone started by hand: it would be pointed at the development
      // database while the seed above prepared the test one. Set SAKEKEEP_E2E_PORT to run the
      // suite next to a development server.
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      name: "auth",
      command: `bunx vite dev --port ${authPort} --bypass-lock`,
      env: {
        ...process.env,
        ...testTarget,
        CLERK_JWT_KEY: testClerk.publicKey,
        CLERK_API_URL: `http://127.0.0.1:${port + 2}`,
        CLERK_SECRET_KEY: clerkSecretKey,
        VITE_CLERK_PUBLISHABLE_KEY: clerkPublishableKey,
        VITE_SAKEKEEP_DEMO_MODE: "false",
        VITE_POSTHOG_PROJECT_TOKEN: "",
      },
      url: `${authBaseUrl}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
})
