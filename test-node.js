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

/* ---------------------------------------------------------------- proof */

/* A backend that is on PATH is not a backend that works. The GitHub runner has
 * systemd-run and refuses every scope it is asked for, which is what these cases
 * pin — with a stub, so the answer is the same on every machine. */
const DENIED = "Failed to start transient scope unit: Access denied as the requested operation requires interactive authentication.\n";
const denied = S.prove("systemd-run", { env: { PATH: fakeBin }, fresh: true,
  spawn: () => ({ status: 1, stdout: "", stderr: DENIED }) });
ok("a backend that is present and refuses is not proved", denied.ok === false && denied.ran === true, JSON.stringify(denied));
ok("…and the sentence it said is carried", /Access denied/.test(denied.reason), denied.reason);
ok("…and it says present-and-refused, not absent", /present and refused/.test(denied.reason), denied.reason);

const proved = S.prove("systemd-run", { env: { PATH: fakeBin }, fresh: true,
  spawn: () => ({ status: 0, stdout: "", stderr: "" }) });
ok("a backend that runs its probe is proved", proved.ok === true && proved.ran === true);
ok("…and the probe is the backend's own smallest command", path.basename(proved.argv[0]) === "systemd-run" && proved.argv.indexOf("--scope") !== -1);

const unstartable = S.prove("systemd-run", { env: { PATH: fakeBin }, fresh: true,
  spawn: () => ({ status: null, error: { code: "EACCES", message: "spawn EACCES" } }) });
ok("a probe that cannot start proves nothing, and does not condemn the backend",
  unstartable.ok === false && unstartable.ran === false, JSON.stringify(unstartable));
const absentProve = S.prove("systemd-run", { env: { PATH: path.join(tmp, "empty") }, fresh: true });
ok("a backend that is not installed is not proved", absentProve.ok === false && absentProve.ran === false);
ok("the direct backend has nothing to prove", S.prove("none").ok === true);

const deniedDetect = S.detect({ env: { PATH: fakeBin }, prove: true, fresh: true,
  spawn: () => ({ status: 1, stdout: "", stderr: DENIED }) });
const srRow = deniedDetect.backends.filter(b => b.name === "systemd-run")[0];
ok("detect({prove:true}) marks a present-but-refusing backend unavailable", srRow.available === false);
ok("…and keeps the reason it gave", /Access denied/.test(srRow.proof_reason), srRow.proof_reason);
ok("…and says the detection proved rather than guessed", deniedDetect.proved === true);

const pathOnly = S.detect({ env: { PATH: fakeBin } });
ok("detect() without prove still only looks at PATH", pathOnly.backends.filter(b => b.name === "systemd-run")[0].available === true);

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

/* The private /tmp must never land on the working directory. The first version of
 * this guard compared for equality with "/tmp", so every cwd of /tmp/... still got
 * the tmpfs and bwrap answered "Can't chdir to /tmp/.../work: No such file or
 * directory" — the six failures the GitHub runner still had after the proof fix. */
/* an explicit /tmp path, not os.tmpdir(): the point is the path, and TMPDIR is not /tmp everywhere */
const underTmp = S.plan(["true"], S.policy({ cwd: "/tmp/sandbox-kit-fixture/work", timeout: 5 }).policy, { detect: withBackends });
ok("a cwd under /tmp is not hidden by a private /tmp", underTmp.argv.join(" ").indexOf("--tmpfs /tmp") === -1);
const atTmp = S.plan(["true"], S.policy({ cwd: "/tmp", timeout: 5, write: ["/tmp/scratch"] }).policy, { detect: withBackends });
ok("a cwd of /tmp is not hidden either", atTmp.argv.join(" ").indexOf("--tmpfs /tmp") === -1);
const elsewhere = S.plan(["true"], S.policy({ cwd: "/usr/share", timeout: 5, write: ["/usr/share"] }).policy, { detect: withBackends });
ok("a cwd elsewhere still gets a private /tmp", elsewhere.argv.join(" ").indexOf("--tmpfs /tmp") !== -1);
const sibling = S.plan(["true"], S.policy({ cwd: "/tmpx/work", timeout: 5, write: ["/tmpx/work"] }).policy, { detect: withBackends });
ok("…and /tmpx is not treated as inside /tmp", sibling.argv.join(" ").indexOf("--tmpfs /tmp") !== -1);
const writeTmp = S.plan(["true"], S.policy({ cwd: "/usr/share", timeout: 5, write: ["/usr/share", "/tmp/scratch"] }).policy, { detect: withBackends });
ok("a write path under /tmp keeps it too", writeTmp.argv.join(" ").indexOf("--tmpfs /tmp") === -1);

const networkOn = S.plan(["curl", "x"], Object.assign({}, pol, { network: true }), { detect: withBackends });
ok("network: true does not unshare the net", networkOn.argv.join(" ").indexOf("--unshare-net") === -1);
ok("…and mounts resolv.conf", networkOn.argv.join(" ").indexOf("--ro-bind /etc/resolv.conf") !== -1);

const lowered = S.plan(["echo", "hi"], Object.assign({}, pol, { allow: ["process", "resources", "network", "read", "identity"] }), { detect: bare });
eq("allow: [] lowers what a run needs to exactly the rest", lowered.missing, ["write"]);
ok("…and the run is still refused, because write scope is what was asked for", lowered.refused === true);

const deniedPlan = S.plan(["echo", "hi"], Object.assign({}, pol, { allowUncontained: true }), { detect: deniedDetect });
ok("a refused backend is never put in the chain", deniedPlan.sandbox !== "systemd-run" && deniedPlan.sandbox.indexOf("systemd-run") === -1, deniedPlan.sandbox);
ok("…and the plan says which one refused", (deniedPlan.unproven || []).some(u => /Access denied/.test(u)), JSON.stringify(deniedPlan.unproven));

const allRefused = S.detect({ env: { PATH: fakeBin }, prove: true, fresh: true,
  spawn: () => ({ status: 1, stdout: "", stderr: DENIED }) });
const refusedByProof = S.plan(["echo", "hi"], pol, { detect: allRefused });
ok("a machine whose only backends refuse is refused, not assumed to work", refusedByProof.refused === true);
ok("…and the reason names the backend and its sentence",
  /systemd-run is present and refused/.test(refusedByProof.reason) && /Access denied/.test(refusedByProof.reason), refusedByProof.reason);

ok("a string argv is refused", S.plan("echo hi", pol, { detect: withBackends }).refused === true);
ok("an empty argv is refused", S.plan([], pol, { detect: withBackends }).refused === true);
ok("and the reason says why", /never takes a shell string/.test(S.plan("echo hi", pol, { detect: withBackends }).reason));

/* ------------------------------------------------------------------- run */

const runnable = Object.assign({}, pol, { allowUncontained: true });
const echo = S.run(["echo", "hello"], runnable);
ok("a run on this machine works", echo.ok, echo.stderr);
eq("stdout is captured", echo.stdout.trim(), "hello");
eq("the exit code is reported", echo.exitCode, 0);
/* Not "none": this suite runs on machines that do have a backend (the GitHub
 * runner has two), so the honest assertion is that the run NAMES what it used. */
ok("the backend is named, even when it is none", typeof echo.sandbox === "string" && echo.sandbox.length > 0, echo.sandbox);
ok("…and the name is one the plan chose", echo.sandbox === S.plan(["echo", "hello"], runnable).sandbox, echo.sandbox);
ok("the run is attributed", echo.startedAt && typeof echo.durationMs === "number");
ok("a refusal is not a run", S.run(["echo", "x"], pol).refused === true);
const noDir = S.run(["echo", "x"], Object.assign({}, runnable, { cwd: path.join(tmp, "nowhere") }));
ok("a missing working directory is named, not reported as a missing binary",
  noDir.refused === true && /does not exist/.test(noDir.reason), noDir.reason);

const exit3 = S.run(["/bin/sh", "-c", "exit 3"], runnable);
ok("a non-zero exit is a failure but not a refusal", exit3.ok === false && exit3.refused === false);
eq("with its code", exit3.exitCode, 3);

const slow = S.run(["/bin/sh", "-c", "sleep 30"], Object.assign({}, runnable, { timeout: 1 }));
ok("the timeout bites", slow.ok === false && slow.timedOut === true, JSON.stringify({ timedOut: slow.timedOut, dur: slow.durationMs }));
ok("…and returns promptly", slow.durationMs < 5000, slow.durationMs + "ms");

const semicolon = S.run(["echo", "a; echo b"], runnable);
eq("an argument containing a shell metacharacter is literal", semicolon.stdout.trim(), "a; echo b");

const browserish = S.run(["echo", "x"], runnable, { spawn: () => ({ status: 0, stdout: "stub", stderr: "" }) });
eq("a caller can supply its own spawn", browserish.stdout, "stub");

/* ---------------------------------------------------------------- probes */

const probeRun = S.probes(runnable);
eq("nine probes are reported", probeRun.rows.length, 9);
const sum = probeRun.summary;
eq("the summary adds up to nine", sum.pass + sum.fail + sum.inconclusive + sum.skipped, 9);
eq("the memory probe is skipped unless asked", probeRun.rows.filter(r => r.id === "P6")[0].result, "skipped");
ok("every probe carries a sentence", probeRun.rows.every(r => r.detail && r.detail.length > 5));
/* These three are about the no-backend case, so they SAY so: with the machine's own
 * backends they would pass or fail depending on where the suite runs. */
const bareRun = S.probes(runnable, { detect: bare });
ok("on a machine with no backend, a write outside the scope fails", bareRun.rows.filter(r => r.id === "P1")[0].result === "fail");
ok("…and the timeout still bites", bareRun.rows.filter(r => r.id === "P7")[0].result === "pass");
ok("…and the backend is still named", bareRun.rows.filter(r => r.id === "P9")[0].result === "pass");
ok("…and it is named none", bareRun.backend === "none", bareRun.backend);
ok("the probe result names the backend", typeof probeRun.backend === "string" && probeRun.backend.length > 0);

/* --------------------------------------------------------------- explain */

const table = S.explain({ detect: withBackends });
ok("the explain table has a row per backend", table.split("\n").filter(l => l.startsWith("| ")).length >= 4);
ok("it names the guarantees", /write scope/.test(table) && /attribution/.test(table));
ok("it marks an absent backend", /absent/.test(S.explain({ detect: bare })));

/* -------------------------------------------------------------- teardown */

fs.rmSync(tmp, { recursive: true, force: true });

/* ---------- the landing page, which every sibling kit publishes and this one did not
 *
 * The 2026-12-19 estate page-guard reported this kit MISSING landing while web-kit,
 * game-kit, art-kit, audio-kit, export-kit, widgets-kit and print-kit all publish
 * docs/index.html. The page is asserted here for the two things a landing page gets
 * wrong quietly: it reaches for a CDN, and it drifts away from the API it documents.
 */
const fsPage = require("fs");
const pagePath = path.join(__dirname, "docs", "index.html");
const page = fsPage.existsSync(pagePath) ? fsPage.readFileSync(pagePath, "utf8") : "";
ok("the kit has a landing page", page.length > 2000, `${page.length} bytes`);
ok("the page is one file: no external script", !/<script[^>]+src=/i.test(page));
ok("no external stylesheet", !/<link[^>]+rel=["']?stylesheet/i.test(page));
ok("nothing is fetched at runtime",
   !/(src|href)=["']https?:\/\/[^"']*\.(js|css|woff2?|png|jpe?g|svg)/i.test(page));
ok("it names the real entry points",
   ["policy(", "run(", "--detect", "--probes", "C1", "C7"].every(f => page.includes(f)));
ok("it states the licence it actually ships under", page.includes("PolyForm Noncommercial"));
ok("and says what it refuses", page.includes("says so, and the run is refused"));

console.log("\n  " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
