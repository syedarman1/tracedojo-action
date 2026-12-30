// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Syed Arman
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const workflowDir = ".github/workflows";

test("workflows pin actions and keep permissions, timeouts, and concurrency", () => {
  const files = readdirSync(workflowDir).filter((name) => name.endsWith(".yml"));
  assert.ok(files.length > 0, "expected workflow files");
  for (const name of files) {
    const text = readFileSync(join(workflowDir, name), "utf8");
    assert.match(text, /^permissions:\n  contents: read$/m, name);
    assert.match(text, /timeout-minutes:\s*\d+/, name);
    assert.match(text, /^concurrency:$/m, name);
    assert.match(text, /cancel-in-progress:/, name);
    for (const line of text.split("\n")) {
      const match = /^\s+(?:- )?uses:\s+(\S+)/.exec(line);
      if (!match) continue;
      const spec = match[1];
      if (spec === "./" || spec.startsWith("./") || spec.startsWith("$/")) continue;
      assert.match(
        spec,
        /^[^@\s]+@[0-9a-f]{40}$/,
        `${name} must pin ${spec} to a full commit SHA`,
      );
    }
  }
});
