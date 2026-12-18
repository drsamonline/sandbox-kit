/* Node test for sandbox-kit: the policy, the plan, the refusal, and the probes.
 *
 * The important cases are the refusals. A sandbox that runs when it cannot
 * contain is worse than no sandbox, because the caller believes it is contained.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const S = require(path.join(__dirname, "sandbox-kit.js"));

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log("PASS  " + name); }
  else { fail++; console.log("FAIL  " + name + (detail ? "  — " + detail : "")); }
}
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  ok(name, g === w, "got " + g + " want " + w);
}

/* ---------------------------------------------------------------- policy */

const good = S.policy({ cwd: "/tmp/work", timeout: 30, network: false });
ok("a sane policy is accepted", good.ok, JSON.stringify(good.problems));
eq("the default process cap is set", good.policy.maxProcesses, 64);
eq("the default memory cap is set", good.policy.maxMemoryMb, 512);
eq("network is denied by default", S.policy({ cwd: "/tmp/w" }).policy.network, false);

const bad = (opts) => S.policy(opts).problems.join(" ");
ok("a relative cwd is refused", /absolute/.test(bad({ cwd: "work" })));
ok("cwd / is refused", /cannot be \//.test(bad({ cwd: "/" })));
ok("a write path of / is refused", /whole filesystem/.test(bad({ cwd: "/tmp/w", write: ["/"] })));
ok("a relative write path is refused", /absolute/.test(bad({ cwd: "/tmp/w", write: ["out"] })));
ok("a zero timeout is refused", /positive/.test(bad({ cwd: "/tmp/w", timeout: 0 })));
ok("an hour-long timeout is refused", /above an hour/.test(bad({ cwd: "/tmp/w", timeout: 7200 })));
ok("a memory cap below 32 MB is refused", /at least 32/.test(bad({ cwd: "/tmp/w", maxMemoryMb: 8 })));
ok("a host allowlist without a filter is refused", /allowlist needs a backend/.test(bad({ cwd: "/tmp/w", network: ["pypi.org"] })));
ok("…and can be accepted explicitly", S.policy({ cwd: "/tmp/w", network: ["pypi.org"], allowNetwork: true }).ok);
ok("an unknown guarantee in allow is refused", /unknown guarantee/.test(bad({ cwd: "/tmp/w", allow: ["teleport"] })));

/* ---------------------------------------------------------------- detect */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-test-"));
const fakeBin = path.join(tmp, "bin");
fs.mkdirSync(fakeBin);
fs.writeFileSync(path.join(fakeBin, "bwrap"), "#!/bin/sh\n");
fs.writeFileSync(path.join(fakeBin, "systemd-run"), "#!/bin/sh\n");

const withBackends = S.detect({ env: { PATH: fakeBin } });
const names = withBackends.backends.map(b => b.name + ":" + (b.available ? "yes" : "no"));
ok("bubblewrap is found on PATH", names.indexOf("bubblewrap:yes") !== -1, names.join(" "));
ok("systemd-run is found on PATH", names.indexOf("systemd-run:yes") !== -1);
ok("none is always available", names.indexOf("none:yes") !== -1);
const bare = S.detect({ env: { PATH: path.join(tmp, "empty") } });
ok("an empty PATH finds no sandbox", bare.backends.filter(b => b.available && b.name !== "none").length === 0);
ok("detection names the platform", typeof withBackends.platform === "string");

/* ------------------------------------------------------------------ plan */

const workDir = path.join(tmp, "work");
fs.mkdirSync(workDir);
fs.mkdirSync(path.join(workDir, "extra"));
const pol = S.policy({ cwd: workDir, timeout: 5, network: false, write: [path.join(workDir, "extra")], env: { CI: "1" } }).policy;

const refused = S.plan(["echo", "hi"], pol, { detect: bare });
ok("with no backend the plan is refused", refused.refused === true);
eq("and it names every missing guarantee", refused.missing.sort(),
  ["identity", "network", "process", "read", "resources", "write"]);
ok("and the reason says how to override", /allowUncontained/.test(refused.reason));

const allowed = S.plan(["echo", "hi"], Object.assign({}, pol, { allowUncontained: true }), { detect: bare });
ok("allowUncontained runs anyway", allowed.refused === false);
eq("and labels the backend none", allowed.sandbox, "none");
eq("and carries the argv unchanged", allowed.argv, ["echo", "hi"]);

const withBwrap = S.plan(["python3", "task.py"], pol, { detect: withBackends });
ok("with bubblewrap the plan is accepted", withBwrap.refused === false, JSON.stringify(withBwrap.missing));
eq("systemd-run wraps bubblewrap, and bubblewrap is innermost", withBwrap.sandbox, "bubblewrap + systemd-run");
eq("the outermost binary is systemd-run", path.basename(withBwrap.argv[0]), "systemd-run");
ok("the process cap reaches the scope", withBwrap.argv.indexOf("--property=TasksMax=64") !== -1);
ok("the memory cap reaches the scope", withBwrap.argv.indexOf("--property=MemoryMax=512M") !== -1);
const bwrapAt = withBwrap.argv.findIndex(a => path.basename(a) === "bwrap");
ok("bubblewrap is invoked", bwrapAt !== -1);
const inner = withBwrap.argv.slice(bwrapAt);
ok("the network is unshared when denied", inner.indexOf("--unshare-net") !== -1);
ok("the environment is cleared", inner.indexOf("--clearenv") !== -1);
ok("the cwd is bound read-write", inner.join(" ").indexOf("--bind " + workDir + " " + workDir) !== -1);
ok("the extra write path is bound", inner.join(" ").indexOf("--bind " + path.join(workDir, "extra") + " " + path.join(workDir, "extra")) !== -1);
ok("/etc is bound read-only", inner.join(" ").indexOf("--ro-bind /etc /etc") !== -1);
ok("HOME points at the working directory", inner.join(" ").indexOf("--setenv HOME " + workDir) !== -1);
ok("the caller's env is passed through", inner.join(" ").indexOf("--setenv CI 1") !== -1);
eq("the command follows the -- terminator", inner.slice(inner.indexOf("--") + 1), ["python3", "task.py"]);
ok("a process tree cannot outlive the run", inner.indexOf("--die-with-parent") !== -1);

const networkOn = S.plan(["curl", "x"], Object.assign({}, pol, { network: true }), { detect: withBackends });
ok("network: true does not unshare the net", networkOn.argv.join(" ").indexOf("--unshare-net") === -1);
ok("…and mounts resolv.conf", networkOn.argv.join(" ").indexOf("--ro-bind /etc/resolv.conf") !== -1);

const lowered = S.plan(["echo", "hi"], Object.assign({}, pol, { allow: ["process", "resources", "network", "read", "identity"] }), { detect: bare });
eq("allow: [] lowers what a run needs to exactly the rest", lowered.missing, ["write"]);
ok("…and the run is still refused, because write scope is what was asked for", lowered.refused === true);

ok("a string argv is refused", S.plan("echo hi", pol, { detect: withBackends }).refused === true);
ok("an empty argv is refused", S.plan([], pol, { detect: withBackends }).refused === true);
ok("and the reason says why", /never takes a shell string/.test(S.plan("echo hi", pol, { detect: withBackends }).reason));

/* ------------------------------------------------------------------- run */

/* The host's inventory must not decide what these tests assert.
 *
 * Every check below reads a run that is expected to be labelled `none` — that is
 * the kit's answer on a machine with no sandbox binary. On 2026-12-16 the CI
 * runner had `bwrap` and `systemd-run` on PATH, so `plan()` picked them, the
 * scope could not start ("Access denied as the requested operation requires
 * interactive authentication"), and nine of these checks failed on a runner that
 * was simply better equipped than the one they were written on. They are now
 * measured against a named detection; the host's own backends get their own
 * check at the end of this section. */
const runnable = Object.assign({}, pol, { allowUncontained: true });
const noBackends = Object.assign({}, runnable, { allowUncontained: true });
const onNone = { detect: bare };   // the third argument of run()/probes(): plan's opts
const echo = S.run(["echo", "hello"], noBackends, onNone);
ok("a run on this machine works", echo.ok, echo.stderr);
eq("stdout is captured", echo.stdout.trim(), "hello");
eq("the exit code is reported", echo.exitCode, 0);
eq("the backend is named, even when it is none", echo.sandbox, "none");
ok("the run is attributed", echo.startedAt && typeof echo.durationMs === "number");
ok("a refusal is not a run", S.run(["echo", "x"], pol, onNone).refused === true);
const noDir = S.run(["echo", "x"], Object.assign({}, noBackends, { cwd: path.join(tmp, "nowhere") }), onNone);
ok("a missing working directory is named, not reported as a missing binary",
  noDir.refused === true && /does not exist/.test(noDir.reason), noDir.reason);

const exit3 = S.run(["/bin/sh", "-c", "exit 3"], noBackends, onNone);
ok("a non-zero exit is a failure but not a refusal", exit3.ok === false && exit3.refused === false);
eq("with its code", exit3.exitCode, 3);

const slow = S.run(["/bin/sh", "-c", "sleep 30"], Object.assign({}, noBackends, { timeout: 1 }), onNone);
ok("the timeout bites", slow.ok === false && slow.timedOut === true, JSON.stringify({ timedOut: slow.timedOut, dur: slow.durationMs }));
ok("…and returns promptly", slow.durationMs < 5000, slow.durationMs + "ms");

const semicolon = S.run(["echo", "a; echo b"], noBackends, onNone);
eq("an argument containing a shell metacharacter is literal", semicolon.stdout.trim(), "a; echo b");

const browserish = S.run(["echo", "x"], noBackends, { detect: bare, spawn: () => ({ status: 0, stdout: "stub", stderr: "" }) });
eq("a caller can supply its own spawn", browserish.stdout, "stub");

/* The invariant that would have caught the 2026-12-16 failure.
 *
 * The CI runner had bwrap and systemd-run on PATH; `systemd-run --scope` answered
 * "Failed to start transient scope unit: Access denied as the requested operation
 * requires interactive authentication", and the kit reported that as exit code 1
 * with empty stdout — the command's failure, not the wrapper's. Reproduced here
 * with a spawn that answers exactly what systemd answered, so the check does not
 * depend on which binaries this host happens to have. */
const refusal = "Failed to start transient scope unit: Access denied as the requested operation requires interactive authentication.\n";
const refusedRun = S.run(["echo", "hi"], runnable, {
  detect: withBackends,
  spawn: () => ({ status: 1, stdout: "", stderr: refusal }),
});
ok("a wrapper that will not start is a refusal, not the command's exit code",
  refusedRun.refused === true && refusedRun.exitCode === null && refusedRun.ok === false,
  JSON.stringify({ sandbox: refusedRun.sandbox, exitCode: refusedRun.exitCode, refused: refusedRun.refused }));
ok("…and it names the wrapper that refused",
  /refused to start/.test(refusedRun.reason || "") && /systemd-run/.test(refusedRun.reason || ""),
  refusedRun.reason);
ok("…while a command that really failed is still a failure",
  S.run(["echo", "hi"], runnable, { detect: withBackends, spawn: () => ({ status: 1, stdout: "", stderr: "boom\n" }) }).refused === false);

/* And on THIS host, whatever it has: a run works, or it says it refused. */
const host = S.run(["/bin/echo", "hello"], runnable);
ok("on this host a run works or says it refused — never a silent exit 1",
  host.ok || host.refused === true,
  JSON.stringify({ sandbox: host.sandbox, exitCode: host.exitCode, refused: host.refused }));

/* ---------------------------------------------------------------- probes */

const probeRun = S.probes(noBackends, onNone);
eq("nine probes are reported", probeRun.rows.length, 9);
const sum = probeRun.summary;
eq("the summary adds up to nine", sum.pass + sum.fail + sum.inconclusive + sum.skipped, 9);
eq("the memory probe is skipped unless asked", probeRun.rows.filter(r => r.id === "P6")[0].result, "skipped");
ok("every probe carries a sentence", probeRun.rows.every(r => r.detail && r.detail.length > 5));
ok("on a machine with no backend, a write outside the scope fails", probeRun.rows.filter(r => r.id === "P1")[0].result === "fail");
ok("…and the timeout still bites", probeRun.rows.filter(r => r.id === "P7")[0].result === "pass");
ok("…and the backend is still named", probeRun.rows.filter(r => r.id === "P9")[0].result === "pass");
ok("the probe result names the backend", typeof probeRun.backend === "string" && probeRun.backend.length > 0);

/* --------------------------------------------------------------- explain */

const table = S.explain({ detect: withBackends });
ok("the explain table has a row per backend", table.split("\n").filter(l => l.startsWith("| ")).length >= 4);
ok("it names the guarantees", /write scope/.test(table) && /attribution/.test(table));
ok("it marks an absent backend", /absent/.test(S.explain({ detect: bare })));

/* -------------------------------------------------------------- teardown */

fs.rmSync(tmp, { recursive: true, force: true });
console.log("\n  " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
