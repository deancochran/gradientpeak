import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const COMPONENT_NAME = /^[a-z0-9][a-z0-9-]*$/;
const SAFE_FILE = /^[a-zA-Z0-9][a-zA-Z0-9.@_/-]*\.(?:[cm]?[jt]sx?|json)$/;
const SAFE_TYPES = new Set([
  "registry:component",
  "registry:file",
  "registry:hook",
  "registry:item",
  "registry:lib",
  "registry:ui",
]);

export function parseRequest(args) {
  const [platform, name, ...extra] = args;
  if (extra.length || !["web", "native"].includes(platform) || !COMPONENT_NAME.test(name ?? "")) {
    throw new Error("Usage: registry <inspect|stage> <web|native> <component-name>");
  }

  return {
    platform,
    name,
    item: platform === "web" ? `@shadcn/${name}` : `@rnr-nativewind/${name}`,
  };
}

export function validateRegistries(registries) {
  const expected = {
    "@shadcn": "https://ui.shadcn.com/",
    "@rnr-nativewind": "https://reactnativereusables.com/",
  };

  for (const [name, prefix] of Object.entries(expected)) {
    const registry = registries?.[name];
    if (typeof registry !== "string" || !registry.startsWith(prefix) || registry.includes("${")) {
      throw new Error(`Unsafe or missing ${name} registry configuration.`);
    }
  }
}

function normalizeSourcePath(filePath) {
  if (typeof filePath !== "string" || path.posix.isAbsolute(filePath)) {
    throw new Error("Registry response contains an unsafe or unsupported source file.");
  }

  const normalized = path.posix.normalize(filePath);
  if (
    normalized === "." ||
    normalized.startsWith("../") ||
    normalized.includes("/../") ||
    !SAFE_FILE.test(normalized)
  ) {
    throw new Error("Registry response contains an unsafe or unsupported source file.");
  }

  return normalized;
}

export function validateResolvedTree(tree) {
  if (!tree || !Array.isArray(tree.files) || tree.files.length === 0) {
    throw new Error("Registry item did not resolve to source files.");
  }

  const files = tree.files.map((file) => {
    if (
      !file ||
      (file.target !== undefined && file.target !== "") ||
      !SAFE_TYPES.has(file.type) ||
      typeof file.content !== "string"
    ) {
      throw new Error("Registry response contains an unsafe or unsupported source file.");
    }

    return { content: file.content, path: normalizeSourcePath(file.path), type: file.type };
  });

  if (new Set(files.map((file) => file.path)).size !== files.length) {
    throw new Error("Registry response contains colliding source paths.");
  }

  return files.sort((a, b) => a.path.localeCompare(b.path));
}

function entriesFor(items, key) {
  return items.flatMap((item) =>
    item[key] && Object.keys(item[key]).length ? [{ item: item.name, value: item[key] }] : [],
  );
}

export function summarizeEffects(items) {
  return {
    css: entriesFor(items, "css"),
    cssVars: entriesFor(items, "cssVars"),
    dependencies: [...new Set(items.flatMap((item) => item.dependencies ?? []))],
    devDependencies: [...new Set(items.flatMap((item) => item.devDependencies ?? []))],
    envVars: entriesFor(items, "envVars"),
    fonts: items.flatMap((item) => (item.font ? [{ item: item.name, value: item.font }] : [])),
    tailwind: items.flatMap((item) =>
      item.tailwind?.config ? [{ item: item.name, value: item.tailwind.config }] : [],
    ),
  };
}

function registryNamespace(reference) {
  const qualified = /^@(shadcn|rnr-nativewind)\/[a-z0-9][a-z0-9-]*$/.exec(reference);
  if (qualified) return `@${qualified[1]}`;

  let url;
  try {
    url = new URL(reference);
  } catch {
    throw new Error(`Unsupported transitive registry reference: ${reference}`);
  }

  const native =
    url.origin === "https://reactnativereusables.com" &&
    /^\/r\/nativewind\/[a-z0-9][a-z0-9-]*\.json$/.test(url.pathname);
  const shadcn =
    url.origin === "https://ui.shadcn.com" &&
    /^\/r\/(?:styles\/[a-z0-9-]+\/)?[a-z0-9][a-z0-9-]*\.json$/.test(url.pathname);
  if ((!native && !shadcn) || url.search || url.hash || url.username || url.password) {
    throw new Error(`Unsupported transitive registry reference: ${reference}`);
  }

  return native ? "@rnr-nativewind" : "@shadcn";
}

function normalizeRegistryReference(reference, parentRegistry) {
  if (typeof reference !== "string") {
    throw new Error("Registry contains an invalid transitive dependency reference.");
  }

  if (COMPONENT_NAME.test(reference)) {
    if (!parentRegistry) {
      throw new Error(`Unsupported transitive registry reference: ${reference}`);
    }
    return `${parentRegistry}/${reference}`;
  }

  registryNamespace(reference);
  return reference;
}

function validateFetchedItem(item, parentRegistry) {
  if (!item || typeof item.name !== "string" || typeof item.type !== "string") {
    throw new Error("Registry returned a malformed item response.");
  }
  if (!Array.isArray(item.registryDependencies ?? [])) {
    throw new Error("Registry returned a malformed item response.");
  }
  return (item.registryDependencies ?? []).map((dependency) =>
    normalizeRegistryReference(dependency, parentRegistry),
  );
}

async function fetchValidatedTree({ sdk, config, item }) {
  const pending = [item];
  const visited = new Set();
  const fetched = [];

  while (pending.length) {
    const current = pending.shift();
    if (visited.has(current)) continue;
    visited.add(current);
    if (visited.size > 32) throw new Error("Registry dependency tree exceeds the review limit.");

    const registry = registryNamespace(current);
    const result = await sdk.getRegistryItems([current], { config, useCache: false });
    if (!Array.isArray(result) || result.length !== 1) {
      throw new Error("Registry returned a malformed item response.");
    }
    const dependencies = validateFetchedItem(result[0], registry);
    fetched.push(result[0]);
    pending.push(...dependencies);
  }

  return fetched;
}

export async function resolveForReview({ sdk, cwd, item }) {
  const config = await sdk.getRegistriesConfig(cwd);
  validateRegistries(config.registries);
  const fetched = await fetchValidatedTree({ config, item, sdk });
  return {
    effects: summarizeEffects(fetched),
    files: validateResolvedTree({ files: fetched.flatMap((entry) => entry.files ?? []) }),
    fetched,
  };
}

async function assertNoSymlink(target) {
  try {
    if ((await lstat(target)).isSymbolicLink()) {
      throw new Error(`Refusing to write through symlink: ${target}`);
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

async function assertNoSymlinks(target) {
  const absolute = path.resolve(target);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  for (const segment of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    await assertNoSymlink(current);
  }
}

async function readIfPresent(file) {
  await assertNoSymlinks(file);
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

async function acquireStageLock(stageDirectory) {
  const lockDirectory = `${stageDirectory}.lock`;
  const parent = path.dirname(lockDirectory);
  await assertNoSymlinks(parent);
  await mkdir(parent, { recursive: true });
  await assertNoSymlinks(parent);
  try {
    await mkdir(lockDirectory);
  } catch (error) {
    if (error?.code === "EEXIST") {
      throw new Error(
        `Staging is already in progress for ${stageDirectory}. Wait for it to finish; this tool never steals locks.`,
      );
    }
    throw error;
  }
  return lockDirectory;
}

export async function stageForReview({ effects, files, stageRoot }) {
  const stageDirectory = path.resolve(stageRoot);
  await assertNoSymlinks(stageDirectory);
  const lockDirectory = await acquireStageLock(stageDirectory);

  try {
    for (const file of files) {
      const target = path.resolve(stageDirectory, file.path);
      if (!target.startsWith(`${stageDirectory}${path.sep}`)) {
        throw new Error("Registry source escapes the staging directory.");
      }
      await assertNoSymlinks(path.dirname(target));
      const current = await readIfPresent(target);
      if (current !== undefined && current !== file.content) {
        throw new Error(
          `Staging collision: ${path.relative(stageDirectory, target)} already differs.`,
        );
      }
    }

    const manifest = `${JSON.stringify(
      {
        files: files.map(({ content, path: filePath, type }) => ({
          path: filePath,
          sha256: createHash("sha256").update(content).digest("hex"),
          type,
        })),
        effects,
        purpose: "Review only. These sources are not installed into packages/ui.",
      },
      null,
      2,
    )}\n`;
    const manifestPath = path.join(stageDirectory, ".shadcn-registry-manifest.json");
    const currentManifest = await readIfPresent(manifestPath);
    if (currentManifest !== undefined && currentManifest !== manifest) {
      throw new Error("Staging collision: existing review manifest differs.");
    }

    await mkdir(stageDirectory, { recursive: true });
    await assertNoSymlinks(stageDirectory);
    const temporaryDirectory = await mkdtemp(
      path.join(path.dirname(stageDirectory), ".shadcn-registry-review-"),
    );

    try {
      for (const file of files) {
        const target = path.join(temporaryDirectory, file.path);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, file.content);
      }
      await writeFile(path.join(temporaryDirectory, ".shadcn-registry-manifest.json"), manifest);

      for (const file of [...files.map((file) => file.path), ".shadcn-registry-manifest.json"]) {
        const from = path.join(temporaryDirectory, file);
        const to = path.join(stageDirectory, file);
        await mkdir(path.dirname(to), { recursive: true });
        await assertNoSymlinks(to);
        if ((await readIfPresent(to)) === undefined) await rename(from, to);
      }
    } finally {
      await rm(temporaryDirectory, { force: true, recursive: true });
    }
  } finally {
    await rm(lockDirectory, { force: true, recursive: true });
  }

  return stageDirectory;
}
