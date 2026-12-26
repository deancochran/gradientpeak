import { resolveAuthCallbackRedirect } from "@repo/auth/callbacks";
import { createFileRoute } from "@tanstack/react-router";

import { isAllowedMobileDeepLink } from "./-mobile-prefix-policy.server";

const FALLBACK_DELAY_MS = 1500;

const isDeepLink = (value: string) => {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return false;
  return !/^https?:\/\//i.test(value);
};

const getSafeFallback = (request: Request, value: string | undefined) => {
  const requestUrl = new URL(request.url);
  const path = resolveAuthCallbackRedirect(
    {
      intent: "post-sign-in",
      target: "web",
      next: value || undefined,
      fallback: "/auth/login",
    },
    {
      appUrl: requestUrl.origin,
      loginPath: "/auth/login",
      // Required by the shared contract; unused for a web fallback.
      mobileScheme: "gradientpeak",
      mobileCallbackPath: "callback",
    },
  );
  return new URL(path, requestUrl.origin).toString();
};

function createTrampolineHtml(nextTarget: string, fallbackTarget: string) {
  // JSON escaping alone does not protect the HTML parser's script boundary.
  const serialize = (value: string) => JSON.stringify(value).replace(/</g, "\\u003c");
  const nextJson = serialize(nextTarget);
  const fallbackJson = serialize(fallbackTarget);
  const fallbackDelay = JSON.stringify(FALLBACK_DELAY_MS);

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Opening GradientPeak</title>
  </head>
  <body>
    <p style="position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden;">Opening GradientPeak...</p>
    <script>
      const nextTarget = ${nextJson};
      const fallbackTarget = ${fallbackJson};
      const fallbackDelayMs = ${fallbackDelay};
      let didHide = false;
      const fallback = () => {
        if (!didHide) {
          window.location.replace(fallbackTarget);
        }
      };
      const timer = window.setTimeout(fallback, fallbackDelayMs);
      const markHidden = () => {
        didHide = true;
        window.clearTimeout(timer);
      };
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") {
          markHidden();
        }
      });
      window.addEventListener("pagehide", markHidden, { once: true });
      window.location.replace(nextTarget);
    </script>
  </body>
</html>`;
}

export const Route = createFileRoute("/auth/open")({
  server: {
    handlers: {
      GET: ({ request }) => {
        const requestUrl = new URL(request.url);
        const nextTarget = requestUrl.searchParams.get("next") ?? undefined;
        const fallbackTarget = getSafeFallback(
          request,
          requestUrl.searchParams.get("fallback") ?? undefined,
        );

        if (!nextTarget || !isDeepLink(nextTarget) || !isAllowedMobileDeepLink(nextTarget)) {
          return Response.redirect(fallbackTarget, 302);
        }

        return new Response(createTrampolineHtml(nextTarget, fallbackTarget), {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      },
    },
  },
});
