import path from "node:path";
import process from "node:process";
import { parseRequest, resolveForReview, stageForReview } from "./registry-lib.mjs";

const [command, ...rawArgs] = process.argv.slice(2);
const args = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;

try {
  if (!["inspect", "stage"].includes(command)) {
    throw new Error("Usage: registry <inspect|stage> <web|native> <component-name>");
  }

  const request = parseRequest(args);
  const sdk = await import("shadcn/registry");
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const uiDirectory = path.join(repoRoot, "packages/ui");
  const result = await resolveForReview({ cwd: uiDirectory, item: request.item, sdk });

  if (command === "inspect") {
    console.log(
      JSON.stringify(
        {
          effects: result.effects,
          files: result.files.map(({ content, ...file }) => ({
            ...file,
            bytes: Buffer.byteLength(content),
          })),
          item: request.item,
          status: "review-required",
        },
        null,
        2,
      ),
    );
  } else {
    const stageDirectory = await stageForReview({
      files: result.files,
      effects: result.effects,
      stageRoot: path.join(
        repoRoot,
        "tooling/shadcn-registry/.staged",
        request.platform,
        request.name,
      ),
    });
    console.log(
      `Staged review sources at ${stageDirectory}. Nothing was installed into packages/ui.`,
    );
  }
} catch (error) {
  console.error(
    `Registry review failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
}
