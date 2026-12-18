/* Node test for the sandbox CLI: the exit codes are the contract.
 *
 * 0 the command ran and succeeded · 1 it ran and failed · 2 bad usage ·
 * 3 it was refused because the machine cannot provide the policy.
 * 1 and 3 are different facts and a caller must be able to tell them apart.
 */
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const CLI = path.join(__dirname, "cli.js");

/* The host's inventory must not decide what these checks assert.
 *
 * Every check below expects the machine to have NO sandbox backend: exit 3 for a
 * policy it cannot meet, `[sandbox: none]` when allow-uncontained runs it. On
 * 2026-12-16 the CI runner had bwrap and systemd-run on PATH, so the CLI planned
 * them, the scope refused to start, and six checks failed on a runner that was
 * simply better equipped than the one they were written on. Detection is pointed
 * at an empty directory; the commands themselves still get the kit's own PATH,
 * which is what `run()` sets on the child. */
const emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-cli-"));
const hermetic = Object.assign({}, process.env, { PATH: emptyBin });
let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log("PASS  " + name); }
  else { fail++; console.log("FAIL  " + name + (detail ? "  — " + detail : "")); }
}
function run(args, env) {
  const r = spawnSync(process.execPath, [CLI].concat(args), {
    encoding: "utf8", timeout: 60000, env: env || hermetic,
  });
  return { code: r.status, out: r.stdout || "", err: r.stderr || "" };
}

let r = run(["--detect"]);
ok("--detect exits 0", r.code === 0, r.err);
ok("it names the platform", /platform: \w+/.test(r.out), r.out);
ok("it lists the backends", /bubblewrap/.test(r.out) && /none/.test(r.out));

r = run(["--explain"]);
ok("--explain prints the guarantee table", /\| Backend \| write scope/.test(r.out), r.out);
ok("it marks an absent backend", /absent/.test(r.out));

r = run(["--cwd", "/tmp", "--", "echo", "hi"]);
ok("a policy this machine cannot meet exits 3", r.code === 3, String(r.code));
ok("…and says the command did not run", /did NOT run/.test(r.err), r.err);
ok("…and nothing was executed", r.out.trim() === "", r.out);

r = run(["--cwd", "/tmp", "--allow-uncontained", "--", "echo", "hi"]);
ok("--allow-uncontained runs it", r.code === 0, r.err);
ok("stdout comes through", r.out.trim() === "hi", r.out);
ok("the backend is named on stderr", /\[sandbox: none\]/.test(r.err), r.err);

r = run(["--cwd", "/tmp", "--allow-uncontained", "--", "/bin/sh", "-c", "exit 4"]);
ok("a failing command exits 1, not 3", r.code === 1, String(r.code));
ok("…and reports the exit code", /exit 4/.test(r.err), r.err);

r = run(["--cwd", "/tmp"]);
ok("a missing -- is a usage error", r.code === 2, String(r.code));
r = run(["--cwd", "/tmp", "--"]);
ok("an empty command is a usage error", r.code === 2, String(r.code));
r = run(["--cwd", "/tmp", "--memory-mb", "8", "--allow-uncontained", "--", "echo", "x"]);
ok("an incoherent policy is refused before anything runs", r.code === 2, String(r.code));
ok("…and says which rule", /at least 32/.test(r.err), r.err);

r = run(["--probes"]);
ok("--probes exits 0", r.code === 0, r.err);
ok("it reports nine probes", (r.out.match(/^\s+P\d /gm) || []).length === 9, r.out);
ok("it names the backend", /backend: /.test(r.out), r.out);
ok("it summarises", /pass · \d+ fail/.test(r.out), r.out);
ok("P6 is skipped without the flag", /P6 skipped/.test(r.out), r.out);

/* And on THIS host, whatever it has: the CLI runs it or refuses it. What it must
 * never do is report a wrapper's refusal as the command's own exit code 1. */
r = run(["--cwd", "/tmp", "--allow-uncontained", "--", "/bin/echo", "hi"], process.env);
ok("on this host the CLI runs the command or refuses it — never a wrapper's exit code",
  r.code === 0 || r.code === 3, "exit " + r.code + ": " + (r.err || "").slice(0, 120));

console.log("\n  " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
