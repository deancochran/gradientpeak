# @repo/ui

`packages/ui` is the source of truth for shared web and mobile UI primitives, shared selectors, and shared fixtures. Apps should consume `@repo/ui` and own their runtime previews.

## Component shape

Keep shared primitives under `src/components/<name>/` and prefer this layout:

- `shared.ts` for shared types and non-platform logic.
- `fixtures.ts` for previews and test scenarios.
- `index.web.tsx` for web implementation.
- `index.native.tsx` for native implementation.

## Theme workflow

Refresh the shadcn theme inputs and generated theme outputs with:

```bash
pnpm --filter @repo/tailwindcss sync:shadcn-theme
pnpm --filter @repo/tailwindcss generate:theme
```

Do not hand-edit synced registry files or generated theme outputs.

## Review upstream registry sources

The registry helper uses the pinned `shadcn/registry` SDK to fetch registry items and
performs its own validated dependency traversal before combining their source files.
It intentionally does not call the SDK's recursive resolver: that resolver refetches
mutable dependencies after preflight validation. Inspect output reports package,
environment, CSS, Tailwind, and font effects for review; it never runs registry code,
installs packages, writes environment variables, changes CSS/Tailwind, or modifies
`packages/ui`.

Configured registry names and dependency references are allowlisted before requests,
but the SDK transport controls redirects. A registry response is therefore still
untrusted review input, not a hard network-host isolation boundary.

```bash
pnpm registry:inspect -- web button
pnpm registry:inspect -- native button
```

To save validated source files for human review, use:

```bash
pnpm registry:stage -- web button
```

Staging writes only source files plus the reviewed-effects manifest to
`tooling/shadcn-registry/.staged/`; it is **not** an install. Integrate reviewed
sources manually.
Reviewed integrations must preserve the package's platform wrappers, registry mirrors,
and generated theme workflow.

## Preview ownership

Shared components live here, but app-owned preview entrypoints stay in the apps.
Mobile previews should stay in `apps/mobile` routes and app-owned tooling.
