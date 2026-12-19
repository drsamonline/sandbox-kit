/* Node test for the sandbox CLI: the exit codes are the contract.
 *
 * 0 the command ran and succeeded · 1 it ran and failed · 2 bad usage ·
 * 3 it was refused because the machine cannot provide the policy.
 * 1 and 3 are different facts and a caller must be able to tell them apart.
 */
const { spawnSync } = require("child_process");
const path = require("path");

const CLI = path.join(__dirname, "cli.js");
let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log("PASS  " + name); }
  else { fail++; console.log("FAIL  " + name + (detail ? "  — " + detail : "")); }
}
function run(args) {
  const r = spawnSync(process.execPath, [CLI].concat(args), { encoding: "utf8", timeout: 60000 });
  return { code: r.status, out: r.stdout || "", err: r.stderr || "" };
}

let r = run(["--detect"]);
ok("--detect exits 0", r.code === 0, r.err);
ok("it names the platform", /platform: \w+/.test(r.out), r.out);
ok("it lists the backends", /bubblewrap/.test(r.out) && /none/.test(r.out));
/* Which backends exist is the machine's business, not the contract's: the GitHub runner
 * has bwrap and a systemd-run that refuses, a laptop may have neither. What --detect
 * must do on ANY machine is mark every row, and always find `none`. */
const detRows = r.out.split("\n").filter(l => /^ {2}\w/.test(l));
ok("every backend row is marked available, absent or REFUSED",
  detRows.length >= 2 && detRows.every(l => /available|absent|REFUSED/.test(l)), r.out);
ok("the direct backend is always available", /^ {2}none\s+available/m.test(r.out), r.out);

r = run(["--explain"]);
ok("--explain prints the guarantee table", /\| Backend \| write scope/.test(r.out), r.out);
ok("the table has a row per backend",
  r.out.split("\n").filter(l => /^\| [a-z]/.test(l)).length >= 3, r.out);
ok("…and each row states the guarantees", /^\| bubblewrap.*\| yes \|/m.test(r.out), r.out);

r = run(["--cwd", "/tmp", "--", "echo", "hi"]);
ok("a policy this machine cannot meet exits 3", r.code === 3, String(r.code));
ok("…and says the command did not run", /did NOT run/.test(r.err), r.err);
ok("…and nothing was executed", r.out.trim() === "", r.out);

r = run(["--cwd", "/tmp", "--allow-uncontained", "--", "echo", "hi"]);
ok("--allow-uncontained runs it", r.code === 0, r.err);
ok("stdout comes through", r.out.trim() === "hi", r.out);
/* "none" is this machine's answer, not the contract's: a machine with a working
 * backend names that one. The contract is that SOMETHING is named. */
ok("the backend is named on stderr", /\[sandbox: (none|bubblewrap|systemd-run|sandbox-exec)( \+ [a-z-]+)?\]/.test(r.err), r.err);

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

console.log("\n  " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
