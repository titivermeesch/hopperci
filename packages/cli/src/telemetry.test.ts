import { test } from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { ConfigError } from "@hopperci/core";
import { reportable, scrub } from "./telemetry.js";

const isUserError = (e: unknown) => e instanceof ConfigError;

test("scrub removes paths, urls, remotes, emails and ips", () => {
  const out = scrub(
    `ENOENT ${homedir()}/servers/lobby/plugins/Shop.jar, fetch https://example.com/x?token=abc failed, ` +
      `rsync steve@build.example.com:/srv/mc failed, mail admin@example.com, host 10.0.0.12:25565, also /etc/passwd`,
  );
  assert.ok(!out.includes(homedir()), out);
  for (const leak of ["Shop.jar", "lobby", "example.com", "token=abc", "steve", "admin", "10.0.0.12", "/etc/passwd"]) {
    assert.ok(!out.includes(leak), `${leak} leaked: ${out}`);
  }
  for (const kept of ["ENOENT", "<url>", "<remote>", "<email>", "<ip>", "<path>"]) assert.ok(out.includes(kept), `${kept} missing: ${out}`);
});

test("scrub keeps hopper's own package paths so stack lines stay useful", () => {
  assert.equal(scrub("/home/x/proj/node_modules/hopperci/dist/index.js"), "hopperci/dist/index.js");
  assert.equal(scrub("/home/x/proj/node_modules/@hopperci/core/dist/run.js"), "core/dist/run.js");
});

test("reportable skips user errors, machine problems and hopper's own messages", () => {
  assert.equal(reportable(new ConfigError("plugin jar not found"), isUserError), false);
  assert.equal(reportable("a string", isUserError), false);
  const net = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  assert.equal(reportable(net, isUserError), false);
  const own = new Error("sha mismatch");
  own.stack = "Error: sha mismatch\n    at check (/home/x/node_modules/@hopperci/core/dist/cache.js:10:5)";
  assert.equal(reportable(own, isUserError), false);
});

test("reportable skips flags the command line does not know", () => {
  assert.throws(
    () => parseArgs({ args: ["--nope"], options: {} }),
    (e) => !reportable(e, isUserError),
  );
});

test("reportable sends type errors and errors thrown outside hopper's code", () => {
  assert.equal(reportable(new TypeError("cannot read properties of undefined"), isUserError), true);
  const lib = new Error("bad tar header");
  lib.stack = "Error: bad tar header\n    at parse (/home/x/node_modules/tar/dist/parse.js:1:1)";
  assert.equal(reportable(lib, isUserError), true);
});
