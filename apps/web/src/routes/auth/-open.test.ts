import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => options,
}));

import { Route as ConfirmRoute } from "./confirm";
import { Route } from "./open";

const origin = "https://app.example.invalid";
const policyEnvKeys = [
  "AUTH_ALLOWED_DEEP_LINK_PREFIXES",
  "NEXT_PUBLIC_MOBILE_AUTH_REDIRECT_URI",
  "NEXT_PUBLIC_MOBILE_AUTH_REDIRECT_FALLBACK",
  "NEXT_PUBLIC_MOBILE_REDIRECT_URI",
  "NEXT_PUBLIC_MOBILE_REDIRECT_FALLBACK",
  "EXPO_PUBLIC_REDIRECT_URL",
] as const;

beforeEach(() => {
  for (const key of policyEnvKeys) vi.stubEnv(key, undefined);
  vi.stubEnv("APP_URL", origin);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", undefined);
});
afterEach(() => vi.unstubAllEnvs());

const get = (
  Route as unknown as {
    server: { handlers: { GET: (context: { request: Request }) => Response } };
  }
).server.handlers.GET;
const confirmGet = (
  ConfirmRoute as unknown as {
    server: { handlers: { GET: (context: { request: Request }) => Promise<Response> } };
  }
).server.handlers.GET;

function request(params: Record<string, string> = {}) {
  return get({
    request: new Request(`${origin}/auth/open?${new URLSearchParams(params)}`),
  });
}

async function runTrampoline(next: string, fallback = "/auth/login") {
  const response = request({ next, fallback });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("no-store");
  const html = await response.text();
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
  expect(scripts).toHaveLength(1);
  const script = scripts[0]?.[1] ?? "";
  // No user data can open/close an HTML element or enter script escaped state.
  expect(script).not.toContain("<");
  const replace = vi.fn();
  const clearTimeout = vi.fn();
  let timeout: (() => void) | undefined;
  const events = new Map<string, () => void>();
  const document = {
    visibilityState: "visible",
    addEventListener: (name: string, callback: () => void) => events.set(name, callback),
  };
  runInNewContext(script, {
    document,
    window: {
      location: { replace },
      setTimeout: (callback: () => void, delay: number) => {
        expect(delay).toBe(1500);
        timeout = callback;
        return 1;
      },
      clearTimeout,
      addEventListener: (name: string, callback: () => void) => events.set(name, callback),
    },
  });
  expect(replace).toHaveBeenCalledExactlyOnceWith(next);
  return { replace, clearTimeout, timeout, document, events };
}

describe("/auth/open", () => {
  it("keeps script-boundary payloads as data and preserves the exact mobile target", async () => {
    const next =
      'gradientpeak://callback?error=</script><script>globalThis.injected=true</script><!--"&line=\u2028\u2029#done';
    const result = await runTrampoline(next);
    result.timeout?.();
    expect(result.replace).toHaveBeenLastCalledWith(`${origin}/auth/login`);
  });

  it("serializes a fallback script boundary without changing its URL", async () => {
    const fallback = "/auth/login?error=</script><script>alert(1)</script>#retry";
    const result = await runTrampoline("gradientpeak://callback", fallback);
    result.timeout?.();
    expect(result.replace).toHaveBeenLastCalledWith(new URL(fallback, origin).toString());
  });

  for (const fallback of [
    "//outside.example.invalid/path",
    "/\\outside.example.invalid/path",
    "https://outside.example.invalid/path",
    "javascript:alert(1)",
    "http://[",
    "/a/..//outside.example.invalid/path",
    `${origin}//outside.example.invalid/path`,
  ]) {
    it(`rejects an unsafe fallback ${JSON.stringify(fallback)}`, async () => {
      const response = request({ fallback });
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(`${origin}/auth/login`);
      const result = await runTrampoline("gradientpeak://callback", fallback);
      result.timeout?.();
      expect(result.replace).toHaveBeenLastCalledWith(`${origin}/auth/login`);
    });
  }

  for (const fallback of ["/plan?view=week#today", `${origin}/plan?view=week#today`]) {
    it(`preserves an internal query and hash ${fallback}`, () => {
      expect(request({ fallback }).headers.get("location")).toBe(`${origin}/plan?view=week#today`);
    });
  }

  it("defaults missing and empty fallback and does not trampoline web or malformed targets", () => {
    for (const next of ["", "https://outside.example.invalid", "not-a-url"]) {
      expect(request({ next }).headers.get("location")).toBe(`${origin}/auth/login`);
      expect(request({ next, fallback: "" }).headers.get("location")).toBe(`${origin}/auth/login`);
    }
  });

  for (const next of [
    "gradientpeak://callback?intent=post-sign-in#done",
    "gradientpeak-dev://callback?intent=email-verification&code=synthetic",
    "gradientpeak-prev://callback?intent=password-reset",
  ]) {
    it(`launches the mobile callback and falls back if still visible: ${next}`, async () => {
      const result = await runTrampoline(next, "/plan?view=week#today");
      result.timeout?.();
      expect(result.replace).toHaveBeenLastCalledWith(`${origin}/plan?view=week#today`);
    });
  }

  for (const event of ["pagehide", "visibilitychange"]) {
    it(`cancels fallback after ${event}`, async () => {
      const result = await runTrampoline("gradientpeak://callback");
      result.document.visibilityState = "hidden";
      result.events.get(event)?.();
      expect(result.clearTimeout).toHaveBeenCalledWith(1);
      result.timeout?.();
      expect(result.replace).toHaveBeenCalledTimes(1);
    });
  }
});

describe("shared configured mobile-prefix policy", () => {
  for (const next of [
    "unapproved://callback",
    "gradientpeak-evil://callback",
    "gradientpeak.dev://callback",
    "javascript://gradientpeak://callback",
    "javascript:alert(1)",
    "data:text/html,gradientpeak://callback",
    "https://outside.example.invalid/gradientpeak://callback",
    "//outside.example.invalid/gradientpeak://callback",
    " gradientpeak://callback",
    "gradientpeak:\n//callback",
    "gradientpeak%3A%2F%2Fcallback",
    "gradientpeak:\\\\callback",
  ]) {
    it(`rejects untrusted or malformed targets without launching a default: ${JSON.stringify(next)}`, () => {
      const response = request({ next, fallback: "/plan?view=week#today" });
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(`${origin}/plan?view=week#today`);
    });
  }

  it("preserves case-insensitive matching and exact approved target bytes", async () => {
    await runTrampoline(
      "GrAdIeNtPeAk://callback?error=</ScRiPt><script>alert(1)</script>&encoded=%3Cscript%3E#done",
    );
  });

  it("uses configured prefixes as an override, not an addition to defaults", async () => {
    vi.stubEnv("AUTH_ALLOWED_DEEP_LINK_PREFIXES", " Custom://callback? , OTHER:// , ");
    await runTrampoline("CuStOm://callback?code=synthetic#done");
    await runTrampoline("other://callback");
    for (const next of [
      "gradientpeak://callback",
      "gradientpeak-dev://callback",
      "gradientpeak-prev://callback",
      "custom://callback-evil?code=synthetic",
      "other-evil://callback",
    ]) {
      expect(request({ next }).status).toBe(302);
      expect(request({ next }).headers.get("location")).toBe(`${origin}/auth/login`);
    }
  });

  for (const key of policyEnvKeys.slice(1)) {
    it(`retains the existing scheme-derived trust from ${key}`, async () => {
      vi.stubEnv(key, "Configured-App://sign-in?from=config");
      vi.stubEnv("AUTH_ALLOWED_DEEP_LINK_PREFIXES", " , ");
      await runTrampoline("configured-app://callback?code=synthetic#done");
      await runTrampoline("gradientpeak://callback");
      vi.stubEnv("AUTH_ALLOWED_DEEP_LINK_PREFIXES", "override://");
      expect(request({ next: "configured-app://callback" }).status).toBe(302);
      await runTrampoline("override://callback");
    });
  }

  it("does not launch a configured default excluded by the explicit allowlist", () => {
    vi.stubEnv("AUTH_ALLOWED_DEEP_LINK_PREFIXES", "approved://");
    vi.stubEnv("NEXT_PUBLIC_MOBILE_AUTH_REDIRECT_URI", "excluded://sign-in");
    for (const next of ["unapproved://callback", "excluded://sign-in", ""]) {
      const response = request({ next });
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(`${origin}/auth/login`);
    }
  });

  it("preserves confirm's existing prefix matching and default selection", async () => {
    vi.stubEnv("AUTH_ALLOWED_DEEP_LINK_PREFIXES", " Custom://callback? , OTHER:// ");
    vi.stubEnv("NEXT_PUBLIC_MOBILE_AUTH_REDIRECT_URI", "configured-default://sign-in");
    for (const [next, expected] of [
      ["CuStOm://callback?code=synthetic#done", "CuStOm://callback?code=synthetic#done"],
      ["OTHER://callback", "OTHER://callback"],
      ["custom://callback-evil", "configured-default://sign-in"],
      ["gradientpeak://callback", "configured-default://sign-in"],
      ["", "configured-default://sign-in"],
    ]) {
      const params = new URLSearchParams({
        intent: "post-sign-in",
        next: next ?? "",
        fallback: "/plan?view=week#today",
      });
      const response = await confirmGet({
        request: new Request(`${origin}/auth/confirm?${params}`),
      });
      expect(response.status).toBe(302);
      const destination = new URL(response.headers.get("location") ?? "");
      expect(destination.pathname).toBe("/auth/open");
      expect(destination.searchParams.get("next")).toBe(expected);
      expect(destination.searchParams.get("fallback")).toBe(`${origin}/plan?view=week#today`);
    }
  });
});
