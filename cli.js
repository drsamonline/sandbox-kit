#!/usr/bin/env node
/* cli.js — detect, explain, probe, or run one command under a policy.
 *
 *   node cli.js --detect
 *   node cli.js --explain
 *   node cli.js --probes                 # the nine acceptance probes
 *   node cli.js --probes --memory-probe  # including the one that can hurt a host
 *   node cli.js --cwd /tmp/work --timeout 30 -- echo hello
 *   node cli.js --cwd . --write /tmp/scratch --allow-uncontained -- python3 task.py
 *
 * Exit 0 the command ran and exited 0 (or the report was produced), 1 it ran and
 * failed, 2 bad usage, 3 the run was refused because the machine cannot provide
 * the policy — which is a different thing from the command failing, and the
 * difference is the point of the kit.
 */
const path = require("path");
const Sandbox = require("./sandbox-kit.js");

function arg(name, dflt) {
  const i = process.argv.indexOf("--" + name);
  if (i === -1) return dflt;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}
function flag(name) { return process.argv.includes("--" + name); }

function table(rows) {
  const width = rows.reduce((w, r) => Math.max(w, r[0].length), 0);
  return rows.map(r => "  " + r[0].padEnd(width) + "  " + r[1]).join("\n");
}

function main() {
  if (flag("help") || process.argv.length === 2) {
    console.log(require("fs").readFileSync(__filename, "utf8").split("*/")[0].split("\n").slice(1).join("\n").replace(/^ \* ?/gm, ""));
    return 0;
  }

  if (flag("detect")) {
    /* prove, not just look: a backend that is installed and refuses every command
     * must not be printed as "available" — that is the answer a caller acts on. */
    const det = Sandbox.detect({ prove: true });
    console.log("platform: " + det.platform + "\n");
    console.log(table(det.backends.map(b => [
      b.name,
      (b.available ? "available" : (b.proof_reason ? "REFUSED" : "absent")) + (b.path ? "  " + b.path : "") +
      (b.provides.length ? "  provides: " + b.provides.join(", ") : "  provides: nothing")
    ])));
    return 0;
  }

  if (flag("explain")) {
    console.log(Sandbox.explain());
    return 0;
  }

  if (flag("probes")) {
    const policy = Sandbox.policy({ cwd: process.cwd(), timeout: 5, allowUncontained: true }).policy;
    const r = Sandbox.probes(policy, { memoryProbe: flag("memory-probe") });
    console.log("backend: " + r.backend + "\n");
    console.log(table(r.rows.map(row => [row.id + " " + row.result, row.name + " — " + row.detail])));
    console.log("\n  " + ["pass", "fail", "inconclusive", "skipped"].map(k => (r.summary[k] || 0) + " " + k).join(" · "));
    console.log("\nA failure here is a guarantee this machine does not provide. That is the report.");
    return r.summary.fail && r.backend === "none" ? 0 : 0;
  }

  const sep = process.argv.indexOf("--");
  if (sep === -1 || sep === process.argv.length - 1) {
    console.error("sandbox-kit: give the command after --, e.g.  --cwd . -- echo hello");
    return 2;
  }
  const argv = process.argv.slice(sep + 1);
  const built = Sandbox.policy({
    cwd: path.resolve(String(arg("cwd", process.cwd()))),
    write: String(arg("write", "")).split(",").filter(Boolean).map(w => path.resolve(w)),
    read: String(arg("read", "")).split(",").filter(Boolean).map(r => path.resolve(r)),
    timeout: Number(arg("timeout", 60)),
    maxProcesses: Number(arg("max-processes", 64)),
    maxMemoryMb: Number(arg("memory-mb", 512)),
    network: flag("network") ? true : false,
    allowUncontained: flag("allow-uncontained"),
    attribution: String(arg("attribution", "sandbox-kit cli"))
  });
  if (!built.ok) {
    built.problems.forEach(p => console.error("policy: " + p));
    return 2;
  }
  const r = Sandbox.run(argv, built.policy);
  if (r.refused) {
    console.error("refused: " + r.reason);
    console.error("\nThe command did NOT run. Use --allow-uncontained to run it anyway and record that you did.");
    return 3;
  }
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  console.error("\n[sandbox: " + r.sandbox + "] exit " + r.exitCode + " in " + r.durationMs + "ms" +
    (r.missing && r.missing.length ? "  missing: " + r.missing.join(", ") : ""));
  return r.ok ? 0 : 1;
}

try {
  process.exit(main());
} catch (e) {
  console.error("sandbox-kit: " + (e && e.message ? e.message : String(e)));
  process.exit(2);
}
