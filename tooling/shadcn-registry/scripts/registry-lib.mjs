import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const COMPONENT_NAME = /^[a-z0-9][a-z0-9-]*$/;
const SAFE_FILE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]*\.(?:[cm]?[jt]sx?|json)$/;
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

function hasUnsafeEffects(tree) {
  return Boolean(
    tree?.dependencies?.length ||
      tree?.devDependencies?.length ||
      tree?.envVars ||
      tree?.css ||
      tree?.cssVars ||
      tree?.tailwind?.config ||
      tree?.fonts?.length,
  );
}

export function validateResolvedTree(tree) {
  if (!tree || hasUnsafeEffects(tree)) {
    throw new Error(
      "Registry item requests dependencies, environment, CSS, Tailwind, fonts, or another unsupported change.",
    );
  }

  if (!Array.isArray(tree.files) || tree.files.length === 0) {
    throw new Error("Registry item did not resolve to source files.");
  }

  const files = tree.files.map((file) => {
    if (
      !file ||
      typeof file.path !== "string" ||
      !SAFE_FILE.test(file.path) ||
      file.path.includes("..") ||
      path.posix.isAbsolute(file.path) ||
      file.target !== undefined ||
      !SAFE_TYPES.has(file.type) ||
      typeof file.content !== "string"
    ) {
      throw new Error("Registry response contains an unsafe or unsupported source file.");
    }

    return { content: file.content, path: file.path, type: file.type };
  });

  if (new Set(files.map((file) => file.path)).size !== files.length) {
    throw new Error("Registry response contains colliding source paths.");
  }

  return files.sort((a, b) => a.path.localeCompare(b.path));
}

export async function resolveForReview({ sdk, cwd, item }) {
  const config = await sdk.getRegistriesConfig(cwd);
  validateRegistries(config.registries);

  const fetched = await sdk.getRegistryItems([item], { config, useCache: false });
  if (
    !Array.isArray(fetched) ||
    fetched.length !== 1 ||
    !fetched[0] ||
    typeof fetched[0].name !== "string" ||
    typeof fetched[0].type !== "string"
  ) {
    throw new Error("Registry returned a malformed item response.");
  }

  const resolved = await sdk.resolveRegistryItems([item], { config, useCache: false });
  return { files: validateResolvedTree(resolved), fetched, resolved };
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

async function assertSafeAncestors(root, target) {
  let current = root;
  await assertNoSymlink(current);
  for (const segment of path.relative(root, target).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    await assertNoSymlink(current);
  }
}

async function readIfPresent(file) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

export async function stageForReview({ files, stageRoot }) {
  const stageDirectory = path.resolve(stageRoot);
  await assertSafeAncestors(path.dirname(stageDirectory), stageDirectory);

  for (const file of files) {
    const target = path.resolve(stageDirectory, file.path);
    if (!target.startsWith(`${stageDirectory}${path.sep}`)) {
      throw new Error("Registry source escapes the staging directory.");
    }
    await assertSafeAncestors(stageDirectory, path.dirname(target));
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
  const temporaryDirectory = `${stageDirectory}.tmp-${process.pid}`;
  await rm(temporaryDirectory, { force: true, recursive: true });
  await mkdir(temporaryDirectory, { recursive: true });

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
      if ((await readIfPresent(to)) === undefined) await rename(from, to);
    }
  } finally {
    await rm(temporaryDirectory, { force: true, recursive: true });
  }

  return stageDirectory;
}
