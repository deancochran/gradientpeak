function extractSchemePrefix(uri: string) {
  const match = uri.match(/^([a-z][a-z0-9+.-]*:\/\/)/i);
  return match?.[1]?.toLowerCase() ?? null;
}

function getAllowedDeepLinkPrefixes() {
  const configuredPrefixes = process.env.AUTH_ALLOWED_DEEP_LINK_PREFIXES?.split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  if (configuredPrefixes && configuredPrefixes.length > 0) {
    return configuredPrefixes;
  }

  const envPrefixes = [
    process.env.NEXT_PUBLIC_MOBILE_AUTH_REDIRECT_URI,
    process.env.NEXT_PUBLIC_MOBILE_AUTH_REDIRECT_FALLBACK,
    process.env.NEXT_PUBLIC_MOBILE_REDIRECT_URI,
    process.env.NEXT_PUBLIC_MOBILE_REDIRECT_FALLBACK,
    process.env.EXPO_PUBLIC_REDIRECT_URL,
  ]
    .filter((value): value is string => Boolean(value))
    .map((value) => extractSchemePrefix(value))
    .filter((value): value is string => Boolean(value));

  return [
    ...new Set(["gradientpeak://", "gradientpeak-dev://", "gradientpeak-prev://", ...envPrefixes]),
  ];
}

// Preserve confirm's configured prefix semantics; callers own default selection.
export function isAllowedMobileDeepLink(value: string) {
  const normalizedValue = value.toLowerCase();
  return getAllowedDeepLinkPrefixes().some((prefix) => normalizedValue.startsWith(prefix));
}
