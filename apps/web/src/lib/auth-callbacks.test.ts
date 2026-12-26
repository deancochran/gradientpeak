import { describe, expect, it } from "vitest";
import {
  buildAuthCallbackUrls,
  resolveAuthCallbackRedirect,
} from "../../../../packages/auth/src/contracts/callbacks";

const env = {
  appUrl: "https://app.example.invalid",
  loginPath: "/auth/login",
  webCallbackPath: "/auth/confirm",
  mobileScheme: "gradientpeak",
  mobileCallbackPath: "callback",
};
const unsafe = [
  "//outside.example.invalid/path",
  "///outside.example.invalid/path",
  "/\\outside.example.invalid/path",
  "\\\\outside.example.invalid/path",
  "/\t/outside.example.invalid/path",
  "https://outside.example.invalid/path",
  "https://app.example.invalid@outside.example.invalid/path",
  "javascript:alert(1)",
  "http://[",
  "/a/..//outside.example.invalid/path",
];

describe("shared auth callback destinations", () => {
  for (const candidate of unsafe) {
    it(`rejects unsafe next and fallback ${JSON.stringify(candidate)}`, () => {
      for (const values of [
        { next: candidate, fallback: "/auth/login" },
        { fallback: candidate },
        { next: "https://outside.example.invalid", fallback: candidate },
      ]) {
        const request = { intent: "post-sign-in" as const, target: "web" as const, ...values };
        const result = buildAuthCallbackUrls(request, env);
        expect(resolveAuthCallbackRedirect(request, env)).toBe("/auth/login");
        expect(result.redirectUrl).toBe("/auth/login");
        const params = new URL(result.callbackUrl).searchParams;
        expect(params.get("fallback")).toBe("/auth/login");
        if (values.next) expect(params.get("next")).toBe("/auth/login");
        expect(new URL(result.redirectUrl, env.appUrl).origin).toBe(env.appUrl);
      }
    });
  }

  it("preserves internal destinations, safe fallback, and configured mobile callbacks", () => {
    for (const next of [
      "/plan?view=week#today",
      `${env.appUrl}/plan?view=week#today`,
      "plan?view=week#today",
    ]) {
      expect(
        resolveAuthCallbackRedirect(
          {
            intent: "post-sign-in",
            target: "web",
            next,
            fallback: "/auth/login",
          },
          env,
        ),
      ).toBe("/plan?view=week#today");
    }
    expect(
      resolveAuthCallbackRedirect(
        {
          intent: "post-sign-in",
          target: "web",
          next: "//outside.example.invalid",
          fallback: "/settings",
        },
        env,
      ),
    ).toBe("/settings");
    expect(
      resolveAuthCallbackRedirect(
        {
          intent: "post-sign-in",
          target: "mobile",
          fallback: "/auth/login",
        },
        env,
      ),
    ).toBe("gradientpeak://callback?intent=post-sign-in");
  });
});
