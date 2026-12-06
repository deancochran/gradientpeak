import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  parseRequest,
  resolveForReview,
  stageForReview,
  validateResolvedTree,
} from "../scripts/registry-lib.mjs";

const config = {
  registries: {
    "@rnr-nativewind": "https://reactnativereusables.com/r/nativewind/{name}.json",
    "@shadcn": "https://ui.shadcn.com/r/styles/new-york/{name}.json",
  },
};
const safeTree = {
  files: [
    {
      content: "export const Button = () => null;\n",
      path: "components/ui/button.tsx",
      type: "registry:ui",
    },
  ],
};

function sdk(tree = safeTree) {
  return {
    getRegistriesConfig: async () => config,
    getRegistryItems: async () => [{ ...tree, name: "button", type: "registry:ui" }],
  };
}

test("uses qualified official registry items for both supported platforms", () => {
  assert.equal(parseRequest(["web", "button"]).item, "@shadcn/button");
  assert.equal(parseRequest(["native", "button"]).item, "@rnr-nativewind/button");
  assert.throws(() => parseRequest(["web", "../button"]));
});

test("fetches validated registry items before exposing reviewed source", async () => {
  const calls = [];
  const source = sdk();
  source.getRegistryItems = async (...args) => {
    calls.push(["get", ...args]);
    return [{ name: "button", type: "registry:ui" }];
  };
  source.getRegistryItems = async (...args) => {
    calls.push(["get", ...args]);
    return [{ ...safeTree, name: "button", type: "registry:ui" }];
  };

  const result = await resolveForReview({
    cwd: "/repo/packages/ui",
    item: "@shadcn/button",
    sdk: source,
  });
  assert.deepEqual(
    calls.map(([method]) => method),
    ["get"],
  );
  assert.equal(result.files[0].path, "components/ui/button.tsx");
});

test("reports registry effects without applying them", async () => {
  const result = await resolveForReview({
    cwd: "/repo/packages/ui",
    item: "@shadcn/button",
    sdk: sdk({
      ...safeTree,
      cssVars: { light: { brand: "red" } },
      dependencies: ["unsafe-package"],
      envVars: { TOKEN: "untrusted" },
    }),
  });
  assert.deepEqual(result.effects.dependencies, ["unsafe-package"]);
  assert.deepEqual(result.effects.envVars, [{ item: "button", value: { TOKEN: "untrusted" } }]);
  assert.deepEqual(result.effects.cssVars, [
    { item: "button", value: { light: { brand: "red" } } },
  ]);

  const malformed = sdk();
  malformed.getRegistryItems = async () => [{}];
  await assert.rejects(
    resolveForReview({ cwd: "/repo/packages/ui", item: "@shadcn/button", sdk: malformed }),
    /malformed/,
  );

  assert.throws(
    () =>
      validateResolvedTree({
        files: [{ content: "x", path: "../escape.ts", type: "registry:ui" }],
      }),
    /unsafe/,
  );
  assert.deepEqual(
    validateResolvedTree({
      files: [
        {
          content: "x",
          path: "components/ui/button.tsx",
          target: "",
          type: "registry:ui",
        },
      ],
    }),
    [{ content: "x", path: "components/ui/button.tsx", type: "registry:ui" }],
  );
  assert.throws(
    () =>
      validateResolvedTree({
        files: [
          {
            content: "x",
            path: "components/ui/button.tsx",
            target: "../../packages/ui",
            type: "registry:ui",
          },
        ],
      }),
    /unsafe/,
  );
  assert.throws(
    () =>
      validateResolvedTree({
        files: [
          { content: "one", path: "components/ui/button.tsx", type: "registry:ui" },
          { content: "two", path: "components/ui/button.tsx", type: "registry:ui" },
        ],
      }),
    /colliding/,
  );
});

test("reports transitive registry font metadata in the staged review manifest", async () => {
  const font = {
    family: "Inter",
    import: "https://fonts.example.test/inter.css",
    provider: "google",
    variable: "--font-inter",
  };
  const source = {
    getRegistriesConfig: async () => config,
    getRegistryItems: async ([reference]) => {
      if (reference === "@shadcn/button") {
        return [
          {
            ...safeTree,
            name: "button",
            registryDependencies: ["@shadcn/inter"],
            type: "registry:ui",
          },
        ];
      }
      if (reference === "@shadcn/inter") {
        return [{ font, name: "inter", type: "registry:font" }];
      }
      throw new Error(`unexpected registry reference: ${reference}`);
    },
  };

  const result = await resolveForReview({
    cwd: "/repo/packages/ui",
    item: "@shadcn/button",
    sdk: source,
  });
  assert.deepEqual(result.effects.fonts, [{ item: "inter", value: font }]);

  const stageRoot = await mkdtemp(path.join(os.tmpdir(), "shadcn-registry-font-"));
  await stageForReview({ effects: result.effects, files: result.files, stageRoot });
  const manifest = JSON.parse(
    await readFile(path.join(stageRoot, ".shadcn-registry-manifest.json"), "utf8"),
  );
  assert.deepEqual(manifest.effects.fonts, [{ item: "inter", value: font }]);
});

test("rejects unallowlisted transitive registry references before another fetch", async () => {
  const source = sdk();
  source.getRegistryItems = async () => [
    {
      name: "button",
      registryDependencies: ["https://example.test/registry.json"],
      type: "registry:ui",
    },
  ];
  await assert.rejects(
    resolveForReview({ cwd: "/repo/packages/ui", item: "@shadcn/button", sdk: source }),
    /Unsupported transitive/,
  );
});

test("qualifies bare dependencies within the referring registry namespace", async () => {
  const webCalls = [];
  const web = {
    getRegistriesConfig: async () => config,
    getRegistryItems: async ([reference]) => {
      webCalls.push(reference);
      if (reference === "@shadcn/alert-dialog") {
        return [
          {
            ...safeTree,
            name: "alert-dialog",
            registryDependencies: ["button"],
            type: "registry:ui",
          },
        ];
      }
      if (reference === "@shadcn/button") {
        return [
          {
            files: [
              {
                ...safeTree.files[0],
                path: "components/ui/transitive-web-button.tsx",
              },
            ],
            name: "button",
            type: "registry:ui",
          },
        ];
      }
      throw new Error(`unexpected registry reference: ${reference}`);
    },
  };
  await resolveForReview({ cwd: "/repo/packages/ui", item: "@shadcn/alert-dialog", sdk: web });
  assert.deepEqual(webCalls, ["@shadcn/alert-dialog", "@shadcn/button"]);

  const nativeCalls = [];
  const native = {
    getRegistriesConfig: async () => config,
    getRegistryItems: async ([reference]) => {
      nativeCalls.push(reference);
      if (reference === "@rnr-nativewind/dialog") {
        return [
          {
            ...safeTree,
            name: "dialog",
            registryDependencies: ["button"],
            type: "registry:ui",
          },
        ];
      }
      if (reference === "@rnr-nativewind/button") {
        return [
          {
            files: [
              {
                ...safeTree.files[0],
                path: "components/ui/transitive-native-button.tsx",
              },
            ],
            name: "button",
            type: "registry:ui",
          },
        ];
      }
      throw new Error(`unexpected registry reference: ${reference}`);
    },
  };
  await resolveForReview({ cwd: "/repo/packages/ui", item: "@rnr-nativewind/dialog", sdk: native });
  assert.deepEqual(nativeCalls, ["@rnr-nativewind/dialog", "@rnr-nativewind/button"]);
});

test("does not refetch mutable responses after validated traversal", async () => {
  const calls = [];
  const source = {
    getRegistriesConfig: async () => config,
    getRegistryItems: async ([reference]) => {
      calls.push(reference);
      if (reference === "@shadcn/button") {
        return [
          {
            files: safeTree.files,
            name: "button",
            registryDependencies: ["@rnr-nativewind/text"],
            type: "registry:ui",
          },
        ];
      }
      if (reference === "@rnr-nativewind/text") {
        return [
          {
            files: [
              {
                content: "export const Text = () => null;\n",
                path: "components/ui/text.tsx",
                type: "registry:ui",
              },
            ],
            name: "text",
            type: "registry:ui",
          },
        ];
      }
      throw new Error(`unexpected network request: ${reference}`);
    },
    resolveRegistryItems: async () => {
      await source.getRegistryItems(["https://example.test/changed-after-preflight.json"]);
    },
  };

  await resolveForReview({ cwd: "/repo/packages/ui", item: "@shadcn/button", sdk: source });
  assert.deepEqual(calls, ["@shadcn/button", "@rnr-nativewind/text"]);
});

test("propagates registry network failures without staging anything", async () => {
  const unavailable = sdk();
  unavailable.getRegistryItems = async () => {
    throw new Error("network unavailable");
  };

  await assert.rejects(
    resolveForReview({
      cwd: "/repo/packages/ui",
      item: "@rnr-nativewind/button",
      sdk: unavailable,
    }),
    /network unavailable/,
  );
});

test("stages review sources idempotently and rejects collisions or symlinks", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "shadcn-registry-"));
  const stageRoot = path.join(directory, "stage");
  await stageForReview({ files: validateResolvedTree(safeTree), stageRoot });
  await stageForReview({ files: validateResolvedTree(safeTree), stageRoot });
  assert.match(
    await readFile(path.join(stageRoot, ".shadcn-registry-manifest.json"), "utf8"),
    /Review only/,
  );

  await writeFile(path.join(stageRoot, "components/ui/button.tsx"), "different");
  await assert.rejects(
    stageForReview({ files: validateResolvedTree(safeTree), stageRoot }),
    /collision/,
  );

  const linkedRoot = path.join(directory, "linked");
  await mkdir(linkedRoot);
  await symlink(directory, path.join(linkedRoot, "source"));
  await assert.rejects(
    stageForReview({
      files: validateResolvedTree(safeTree),
      stageRoot: path.join(linkedRoot, "source", "stage"),
    }),
    /symlink/,
  );

  const manifestLink = path.join(directory, "manifest-link");
  await mkdir(manifestLink);
  await symlink(
    path.join(directory, "manifest-target"),
    path.join(manifestLink, ".shadcn-registry-manifest.json"),
  );
  await assert.rejects(
    stageForReview({ files: validateResolvedTree(safeTree), stageRoot: manifestLink }),
    /symlink/,
  );

  const leafLink = path.join(directory, "leaf-link");
  await mkdir(path.join(leafLink, "components/ui"), { recursive: true });
  await symlink(
    path.join(directory, "leaf-target"),
    path.join(leafLink, "components/ui/button.tsx"),
  );
  await assert.rejects(
    stageForReview({ files: validateResolvedTree(safeTree), stageRoot: leafLink }),
    /symlink/,
  );

  const projectSource = path.join(directory, "packages/ui");
  const stagedAlias = path.join(directory, "tooling/shadcn-registry/.staged");
  await mkdir(projectSource, { recursive: true });
  await mkdir(path.dirname(stagedAlias), { recursive: true });
  await symlink(projectSource, stagedAlias);
  await assert.rejects(
    stageForReview({
      files: validateResolvedTree(safeTree),
      stageRoot: path.join(stagedAlias, "native/button"),
    }),
    /symlink/,
  );
});

test("serializes conflicting stages so one complete manifest wins", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "shadcn-registry-race-"));
  const stageRoot = path.join(directory, "stage");
  const first = validateResolvedTree({
    files: [{ content: "first", path: "components/ui/button.tsx", type: "registry:ui" }],
  });
  const second = validateResolvedTree({
    files: [{ content: "second", path: "components/ui/button.tsx", type: "registry:ui" }],
  });
  const results = await Promise.allSettled([
    stageForReview({ effects: { dependencies: ["first"] }, files: first, stageRoot }),
    stageForReview({ effects: { dependencies: ["second"] }, files: second, stageRoot }),
  ]);

  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);

  const manifest = JSON.parse(
    await readFile(path.join(stageRoot, ".shadcn-registry-manifest.json"), "utf8"),
  );
  const file = await readFile(path.join(stageRoot, manifest.files[0].path), "utf8");
  assert.equal(manifest.files[0].sha256, createHash("sha256").update(file).digest("hex"));
});
