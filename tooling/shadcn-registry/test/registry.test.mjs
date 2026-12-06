import assert from "node:assert/strict";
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
    getRegistryItems: async () => [{ name: "button", type: "registry:ui" }],
    resolveRegistryItems: async () => tree,
  };
}

test("uses qualified official registry items for both supported platforms", () => {
  assert.equal(parseRequest(["web", "button"]).item, "@shadcn/button");
  assert.equal(parseRequest(["native", "button"]).item, "@rnr-nativewind/button");
  assert.throws(() => parseRequest(["web", "../button"]));
});

test("fetches and resolves registry items before exposing reviewed source", async () => {
  const calls = [];
  const source = sdk();
  source.getRegistryItems = async (...args) => {
    calls.push(["get", ...args]);
    return [{ name: "button", type: "registry:ui" }];
  };
  source.resolveRegistryItems = async (...args) => {
    calls.push(["resolve", ...args]);
    return safeTree;
  };

  const result = await resolveForReview({
    cwd: "/repo/packages/ui",
    item: "@shadcn/button",
    sdk: source,
  });
  assert.deepEqual(
    calls.map(([method]) => method),
    ["get", "resolve"],
  );
  assert.equal(result.files[0].path, "components/ui/button.tsx");
});

test("rejects unsafe registry effects and malformed source paths", async () => {
  for (const tree of [
    { ...safeTree, dependencies: ["unsafe-package"] },
    { ...safeTree, cssVars: { light: { brand: "red" } } },
    { ...safeTree, envVars: { TOKEN: "untrusted" } },
  ]) {
    await assert.rejects(
      resolveForReview({
        cwd: "/repo/packages/ui",
        item: "@shadcn/button",
        sdk: sdk(tree),
      }),
      /dependencies|CSS|environment/,
    );
  }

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
});
