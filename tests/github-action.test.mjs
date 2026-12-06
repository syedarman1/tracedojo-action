// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Syed Arman
import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  assertSupportedNode,
  ActionSetupError,
} from "../scripts/action-runtime.mjs";

test("action accepts the SDK Node minimum and newer major versions", () => {
  for (const version of ["22.23.1", "22.23.2", "22.24.0", "23.0.0", "24.0.0", "26.0.0"]) {
    assert.doesNotThrow(() => assertSupportedNode(version), version);
  }
  for (const version of [
    "18.20.8",
    "20.99.0",
    "22.5.1",
    "22.23.0",
    "invalid",
  ]) {
    assert.throws(
      () => assertSupportedNode(version),
      (error) => {
        assert.ok(error instanceof ActionSetupError);
        assert.match(error.message, /Use Node 22\.23\.1 or later/);
        return true;
      },
    );
  }
});

test("action preserves failure/incomplete exits and treats shell-looking paths as data", () => {
  mkdirSync(".tracedojo", { recursive: true });
  const dir = mkdtempSync(".tracedojo/action-test-");
  try {
    const config = JSON.parse(
      readFileSync("node_modules/@tracedojo/sdk/templates/workflow.json", "utf8"),
    );
    const original = readFileSync("node_modules/@tracedojo/sdk/templates/adapter.mjs", "utf8");
    const workflow = join(dir, "workflow.json");
    const adapter = join(dir, "adapter.mjs");
    writeFileSync(workflow, JSON.stringify(config));
    writeFileSync(adapter, original);
    const run = (report, overrides = {}) =>
      spawnSync(process.execPath, ["scripts/github-action.mjs"], {
        env: {
          ...process.env,
          TD_CONFIG: workflow,
          TD_ADAPTER: adapter,
          TD_TRIALS: "1",
          TD_REPORT: report,
          GITHUB_OUTPUT: "",
          ...overrides,
        },
        encoding: "utf8",
      });
    const safe = join(dir, "report; echo injected.json");
    assert.equal(run(safe).status, 0);
    assert.ok(existsSync(safe));
    assert.equal(run(safe).status, 2, "must not overwrite evidence");
    const invalid = run(join(dir, "invalid.json"), { TD_TRIALS: "1; exit 0" });
    assert.equal(invalid.status, 2);
    assert.match(
      invalid.stderr,
      /TraceDojo setup failed\. Trials must be 1–20\./,
    );
    assert.doesNotMatch(invalid.stderr, /1; exit 0/);
    const outside = run("../outside.json");
    assert.equal(outside.status, 2);
    assert.match(outside.stderr, /Use paths inside the checkout/);
    writeFileSync(
      adapter,
      original.replace(
        "          operationKey,",
        "          operationKey: String(attempt),",
      ),
    );
    assert.equal(run(join(dir, "failed.json")).status, 1);
    writeFileSync(adapter, original);
    config.scenarios = [
      {
        ...config.scenarios[0],
        fault: { ...config.scenarios[0].fault, occurrence: 5 },
      },
    ];
    writeFileSync(workflow, JSON.stringify(config));
    assert.equal(run(join(dir, "incomplete.json")).status, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("action uploads the saved report when given a token, and fails a passing job if the upload fails", async () => {
  const { createServer } = await import("node:http");
  const { spawn } = await import("node:child_process");
  mkdirSync(".tracedojo", { recursive: true });
  const dir = mkdtempSync(".tracedojo/action-upload-");
  const project = "11111111-2222-4333-8444-555555555555";
  const token = `td_upload_${"a".repeat(64)}`;
  const received = [];
  let reject = false;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      received.push({ url: request.url, auth: request.headers.authorization });
      if (reject) {
        response.writeHead(403).end();
        return;
      }
      const reports = JSON.parse(body).reports;
      response
        .writeHead(201, { "content-type": "application/json" })
        .end(
          JSON.stringify({
            inserted: reports.length,
            duplicates: 0,
            runIds: reports.map((r) => r.id),
          }),
        );
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${server.address().port}`;
  const run = (report, overrides = {}) =>
    new Promise((done) => {
      const child = spawn(process.execPath, ["scripts/github-action.mjs"], {
        env: {
          ...process.env,
          TD_CONFIG: "node_modules/@tracedojo/sdk/templates/workflow.json",
          TD_ADAPTER: "node_modules/@tracedojo/sdk/templates/adapter.mjs",
          TD_TRIALS: "1",
          TD_REPORT: join(dir, report),
          TD_UPLOAD_TOKEN: token,
          TD_PROJECT: project,
          TD_URL: url,
          GITHUB_OUTPUT: "",
          ...overrides,
        },
      });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (out += chunk));
      child.on("close", (status) => done({ status, out }));
    });
  try {
    const uploaded = await run("uploaded.json");
    assert.equal(uploaded.status, 0, uploaded.out);
    assert.match(uploaded.out, /Uploaded \d+ new reports\./);
    assert.equal(received[0].url, `/api/projects/${project}/runs`);
    assert.equal(received[0].auth, `Bearer ${token}`);

    reject = true;
    const failed = await run("rejected.json");
    assert.equal(failed.status, 2, failed.out);
    assert.match(failed.out, /TraceDojo upload failed/);
    assert.ok(existsSync(join(dir, "rejected.json")));

    const before = received.length;
    const skipped = await run("skipped.json", { TD_UPLOAD_TOKEN: "" });
    assert.equal(skipped.status, 0, skipped.out);
    assert.equal(received.length, before);

    const missing = await run("missing.json", { TD_PROJECT: "" });
    assert.equal(missing.status, 2);
    assert.match(missing.out, /Set project to your TraceDojo project ID/);
    assert.doesNotMatch(missing.out, new RegExp(token));
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
