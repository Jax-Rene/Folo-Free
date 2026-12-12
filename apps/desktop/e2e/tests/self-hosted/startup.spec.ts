import { expect, test } from "@playwright/test"

const now = new Date().toISOString()
const user = {
  id: "10001",
  name: "Local Reader",
  email: "reader@example.test",
  emailVerified: true,
  image: null,
  handle: "reader",
  role: "free",
  createdAt: now,
  updatedAt: now,
}
const session = {
  id: "10002",
  userId: user.id,
  createdAt: now,
  updatedAt: now,
  expiresAt: new Date(Date.now() + 3600000).toISOString(),
}

for (const signedIn of [false, true]) {
  test(signedIn ? "reader startup" : "guest startup", async ({ page, baseURL, context }) => {
    const external = new Set<string>()
    const calls = new Set<string>()
    const errors: string[] = []
    page.on("pageerror", (error) => {
      errors.push(error.message)
    })
    await context.route("**/*", async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const path = url.pathname
      if (url.origin !== baseURL) {
        external.add(url.origin)
        return route.abort()
      }
      if (
        !["fetch", "xhr"].includes(req.resourceType()) ||
        /^\/(?:assets|vendor|locales)\//.test(path)
      )
        return route.continue()
      calls.add(`${req.method()} ${path}`)
      const data = (data: unknown) => route.fulfill({ json: { code: 0, data } })
      switch (path) {
        case "/better-auth/get-session":
          return route.fulfill({
            body: JSON.stringify(signedIn ? { session, user, role: user.role } : null),
            contentType: "application/json",
          })
        case "/better-auth/get-providers":
          return route.fulfill({ json: {} })
        case "/status/configs":
          return data({ PAYMENT_ENABLED: false, PAYMENT_PLAN_LIST: [] })
        case "/sync/state":
          return data({ lastSyncId: 1 })
        case "/sync/delta":
          return data({ lastSyncId: 1, hasMore: false, reset: false, actions: [] })
        case "/settings":
          return route.fulfill({ json: { settings: {}, updated: {} } })
        case "/reads":
          return data({})
        case "/actions":
          return data(null)
        case "/entries":
        case "/subscriptions":
          return data([])
        case "/better-auth/sign-in/email":
          return route.fulfill({
            status: 401,
            json: { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid credentials" },
          })
        default:
          errors.push(`Unexpected endpoint: ${path}`)
          return route.fulfill({ status: 404, json: {} })
      }
    })
    await page.goto("/")
    const common = [
      "GET /better-auth/get-session",
      "GET /status/configs",
      "GET /subscriptions",
      "POST /entries",
    ]
    await expect.poll(() => [...calls]).toEqual(expect.arrayContaining(common))
    if (signedIn) {
      await expect(page.getByTestId("profile-menu-trigger").first()).toBeVisible()
      await expect
        .poll(() => [...calls])
        .toEqual(
          expect.arrayContaining([
            "GET /settings",
            "GET /sync/state",
            "GET /reads",
            "GET /actions",
          ]),
        )
    } else {
      const control = (id: string) => page.getByTestId(id).first()
      await control("login-button").click()
      await control("login-provider-credential").click()
      await control("register-switch-login").click()
      await control("login-email-input").fill(user.email)
      await control("login-password-input").fill("invalid-example")
      const [request] = await Promise.all([
        page.waitForRequest(`${baseURL}/better-auth/sign-in/email`),
        control("login-submit").click(),
      ])
      expect(request.method()).toBe("POST")
      expect(request.headers()["x-token"]).toBeUndefined()
      expect(calls.has("GET /better-auth/get-providers")).toBe(true)
    }
    console.log([...calls].sort().join(", "))
    expect([...external]).toEqual([])
    expect(errors).toEqual([])
  })
}
