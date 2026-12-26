import { afterEach, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => options,
}));

import { Route } from "./confirm";

const get = (
  Route as unknown as {
    server: { handlers: { GET: (input: { request: Request }) => Promise<Response> } };
  }
).server.handlers.GET;
const appUrl = "https://app.example.invalid";

afterEach(() => vi.unstubAllEnvs());

async function confirm(params: Record<string, string>) {
  vi.stubEnv("APP_URL", appUrl);
  const url = new URL("/auth/confirm", appUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await get({ request: new Request(url) });
  expect(response.status).toBe(302);
  const location = response.headers.get("location");
  if (!location) throw new Error("Expected redirect location");
  return new URL(location);
}

for (const candidate of [
  "//outside.example.invalid/path",
  "///outside.example.invalid/path",
  "/\\outside.example.invalid/path",
  "/\n/outside.example.invalid/path",
  "https://outside.example.invalid/path",
  "https://app.example.invalid@outside.example.invalid/path",
  "javascript:alert(1)",
  "http://[",
]) {
  it(`keeps public next and fallback on-origin: ${JSON.stringify(candidate)}`, async () => {
    for (const field of ["next", "fallback"]) {
      expect((await confirm({ target: "web", [field]: candidate })).href).toBe(
        `${appUrl}/auth/login`,
      );
    }
    const mobile = await confirm({ intent: "post-sign-in", fallback: candidate });
    expect(mobile.searchParams.get("fallback")).toBe(`${appUrl}/auth/login`);
  });
}

it("preserves valid internal web and approved mobile destinations without expanding trust", async () => {
  for (const next of ["/plan?view=week#today", `${appUrl}/plan?view=week#today`]) {
    expect((await confirm({ target: "web", next })).href).toBe(`${appUrl}/plan?view=week#today`);
  }
  vi.stubEnv("AUTH_ALLOWED_DEEP_LINK_PREFIXES", "gradientpeak://");
  vi.stubEnv("NEXT_PUBLIC_MOBILE_AUTH_REDIRECT_URI", "gradientpeak://sign-in");
  for (const next of ["gradientpeak://callback", "unapproved://callback"]) {
    const result = await confirm({ intent: "post-sign-in", next, fallback: "/plan" });
    expect(result.origin).toBe(appUrl);
    expect(result.pathname).toBe("/auth/open");
    expect(result.searchParams.get("next")).toBe(
      next.startsWith("gradientpeak://") ? next : "gradientpeak://sign-in",
    );
    expect(result.searchParams.get("fallback")).toBe(`${appUrl}/plan`);
  }
});

it("preserves generated mobile callbacks and the public route's narrower relative-path policy", async () => {
  vi.stubEnv("EXPO_PUBLIC_APP_SCHEME", "gradientpeak");
  const mobile = await confirm({
    target: "mobile",
    intent: "post-sign-in",
    fallback: "//outside.example.invalid",
  });
  expect(mobile.origin).toBe(appUrl);
  expect(mobile.pathname).toBe("/auth/open");
  expect(mobile.searchParams.get("next")).toBe("gradientpeak://callback?intent=post-sign-in");
  expect(mobile.searchParams.get("fallback")).toBe(`${appUrl}/auth/login`);
  expect((await confirm({ target: "web", next: "plan" })).href).toBe(`${appUrl}/auth/login`);
  expect((await confirm({ target: "web", fallback: "/settings" })).href).toBe(`${appUrl}/settings`);
  expect((await confirm({ target: "web", next: "/a/..//outside.example.invalid" })).origin).toBe(
    appUrl,
  );
});
