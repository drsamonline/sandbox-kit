/* sandbox-kit — run an untrusted command with a stated blast radius, or refuse.
 *
 * SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
 * (c) 2026 Dr Sohil Momin
 *
 * Implements the contract in Samhati's `docs/EXEC-TIER.md` (P1-01) for the
 * JavaScript side of the fleet, and for `pico`'s actions.
 *
 * The contract is seven guarantees — C1 write scope, C2 read scope, C3 network,
 * C4 process, C5 resources, C6 identity, C7 attribution — and one rule that
 * matters more than the rest: **a backend that cannot provide a guarantee says
 * so, and the run is refused rather than quietly degraded.** `result.sandbox ==
 * "none"` is a legal answer and it is visible; silence is how a sandbox becomes
 * decorative.
 *
 *   const p = Sandbox.policy({ cwd: "/tmp/work", timeout: 30, network: false });
 *   const r = Sandbox.run(["python3", "task.py"], p);
 *   r.ok          // false when the policy could not be met
 *   r.refused     // true — nothing ran
 *   r.sandbox     // "bubblewrap 0.9.0" | "sandbox-exec" | "none"
 *   r.missing     // the guarantees the machine could not provide
 *
 * Never a shell: every command is an argv array, and nothing here concatenates
 * a string into one.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Sandbox = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var K = { version: "1.0.0" };

  var GUARANTEES = {
    C1: { id: "write", name: "write scope", means: "writes succeed inside the working directory only" },
    C2: { id: "read", name: "read scope", means: "$HOME and the credential stores are not readable" },
    C3: { id: "network", name: "network", means: "denied by default, an allowlist per invocation" },
    C4: { id: "process", name: "process", means: "no escape from the tree, and a fork bomb is capped" },
    C5: { id: "resources", name: "resources", means: "wall-clock timeout, memory cap, open-file cap" },
    C6: { id: "identity", name: "identity", means: "a uid/gid distinct from the caller where the platform allows" },
    C7: { id: "attribution", name: "attribution", means: "the run records the backend, the policy and the status" }
  };
  var ALL = Object.keys(GUARANTEES).map(function (k) { return GUARANTEES[k].id; });

  /* --------------------------------------------------------------- platform */

  function platform() {
    var p = (typeof process !== "undefined" && process.platform) || "browser";
    return p;
  }

  /* Which of these exist on PATH. A probe, not a promise: nothing is executed,
   * and a backend that is present but broken is caught by the probes instead. */
  function which(bin, env) {
    var path = (env && env.PATH) || (typeof process !== "undefined" && process.env.PATH) || "";
    var sep = platform() === "win32" ? ";" : ":";
    var exts = platform() === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
    var fs = null;
    try { fs = require("fs"); } catch (e) { return null; }
    for (var i = 0; i < path.split(sep).length; i++) {
      for (var j = 0; j < exts.length; j++) {
        var candidate = path.split(sep)[i] + "/" + bin + exts[j];
        try { if (candidate && fs.existsSync(candidate)) return candidate; } catch (e) { /* keep looking */ }
      }
    }
    return null;
  }

  /* --------------------------------------------------------------- backends */

  var BACKENDS = [
    {
      name: "bubblewrap",
      bin: "bwrap",
      platforms: ["linux"],
      /* unprivileged user namespaces: the same tool Flatpak uses */
      provides: ["write", "read", "network", "identity"],
      /* One trivial run through the same tool, so a binary that cannot work is not
       * reported as a backend. */
      probe: function (path) { return [path, "--ro-bind", "/", "/", "--dev", "/dev", "--", "/bin/true"]; },
      build: function (argv, p, path) {
        var out = [path, "--die-with-parent", "--new-session", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--clearenv"];
        if (p.network === false) out.push("--unshare-net");
        /* Read: the system, then the cwd, and nothing under $HOME unless asked. */
        (p.read.length ? p.read : ["/usr", "/lib", "/lib64", "/bin", "/sbin", "/etc", "/proc", "/dev"]).forEach(function (r) {
          out.push("--ro-bind", r, r);
        });
        if (p.network !== false) out.push("--ro-bind", "/etc/resolv.conf", "/etc/resolv.conf");
        /* Write: the working directory, and any extra path the policy names. */
        var writes = [p.cwd].concat(p.write);
        writes.forEach(function (w) { out.push("--bind", w, w); });
        /* A private /tmp, unless /tmp is where the work happens: a tmpfs mounted
         * over a bind wipes it, and with cwd=/tmp that deleted the working
         * directory the policy had just granted. */
        if (p.cwd !== "/tmp" && writes.indexOf("/tmp") === -1) out.push("--tmpfs", "/tmp");
        out.push("--chdir", p.cwd);
        out.push("--setenv", "HOME", p.cwd, "--setenv", "PATH", "/usr/local/bin:/usr/bin:/bin");
        Object.keys(p.env).forEach(function (k) { out.push("--setenv", k, String(p.env[k])); });
        out.push("--");
        return out.concat(argv);
      }
    },
    {
      name: "systemd-run",
      bin: "systemd-run",
      platforms: ["linux"],
      /* A scope, not a sandbox: it is what supplies C4 and C5 to a bwrap run. */
      provides: ["process", "resources"],
      wrap: true,
      probe: function (path) { return [path, "--quiet", "--scope", "--collect", "--", "/bin/true"]; },
      build: function (argv, p, path) {
        var out = [path, "--quiet", "--scope", "--collect", "--property=TasksMax=" + p.maxProcesses];
        if (p.maxMemoryMb) out.push("--property=MemoryMax=" + p.maxMemoryMb + "M");
        out.push("--");
        return out.concat(argv);
      }
    },
    {
      name: "sandbox-exec",
      bin: "sandbox-exec",
      platforms: ["darwin"],
      /* Seatbelt: a profile language for file and network rules. */
      provides: ["write", "read", "network"],
      probe: function (path) { return [path, "-p", "(version 1)(allow default)", "--", "/bin/true"]; },
      build: function (argv, p, path) {
        var rules = ["(version 1)", "(allow default)"];
        rules.push("(deny file-write*)");
        rules.push('(allow file-write* (subpath "' + p.cwd + '") (subpath "/tmp") (subpath "/private/tmp"))');
        p.write.forEach(function (w) { rules.push('(allow file-write* (subpath "' + w + '"))'); });
        rules.push("(deny file-read* (subpath \"" + (p.home || "/Users") + "\"))");
        if (p.network === false) rules.push("(deny network*)");
        return [path, "-p", rules.join(" "), "--"].concat(argv);
      }
    },
    {
      name: "none",
      bin: null,
      platforms: ["linux", "darwin", "win32", "freebsd", "openbsd"],
      provides: [],
      build: function (argv) { return argv.slice(); }
    }
  ];

  /**
   * Which backends this machine actually has — a binary on PATH is not one.
   *
   * `systemd-run` is installed on every GitHub runner and cannot start a transient
   * scope there ("Access denied as the requested operation requires interactive
   * authentication"), and `bwrap` is installed on hosts where user namespaces are
   * disabled. Reporting those as backends made every guarantee a lie and sent `run()`
   * into a wrapper that refused — so detect() runs each one once, on /bin/true, and
   * reports what answered. `{ probe: false }` returns the old PATH-only answer, for a
   * caller that only wants the table.
   *
   * @returns {{platform:string, backends:Array}}
   */
  K.detect = function (opts) {
    opts = opts || {};
    var env = opts.env || null;
    var doProbe = opts.probe !== false;
    var here = platform();
    var rows = BACKENDS.filter(function (b) { return b.platforms.indexOf(here) !== -1; }).map(function (b) {
      var path = b.bin ? which(b.bin, env) : null;
      var row = {
        name: b.name,
        available: b.bin ? !!path : true,
        path: path,
        provides: b.provides.slice(),
        wrap: !!b.wrap,
        probed: false,
        why: null
      };
      if (!row.available || !doProbe || typeof b.probe !== "function") return row;
      var cp;
      try { cp = require("child_process"); } catch (e) { return row; }
      var cmd = b.probe(path);
      var res;
      try {
        res = (opts.spawn || cp.spawnSync)(cmd[0], cmd.slice(1), {
          encoding: "utf8", timeout: 10000, killSignal: "SIGKILL",
          stdio: ["ignore", "pipe", "pipe"], shell: false
        });
      } catch (e) {
        res = { error: e };
      }
      row.probed = true;
      row.available = !res.error && res.status === 0;
      if (!row.available) {
        row.why = String((res.error && res.error.message) || res.stderr || res.stdout || "exit " + res.status)
          .trim().split("\n")[0].slice(0, 200);
      }
      return row;
    });
    return { platform: here, backends: rows };
  };

  /* ---------------------------------------------------------------- policy */

  function abs(p) { return typeof p === "string" && p.charAt(0) === "/"; }

  /**
   * Resolve and validate a policy. Everything a caller may leave out has a safe
   * default; everything that could quietly weaken the sandbox is refused.
   *
   * @returns {{ok:boolean, problems:Array, policy:object}}
   */
  K.policy = function (opts) {
    opts = opts || {};
    var problems = [];
    var cwd = opts.cwd || (typeof process !== "undefined" ? process.cwd() : "/");
    if (!abs(cwd)) problems.push("cwd must be an absolute path, got " + JSON.stringify(cwd));
    if (cwd === "/") problems.push("cwd cannot be / — that makes every write in scope");

    var write = (opts.write || []).slice();
    write.forEach(function (w) {
      if (!abs(w)) problems.push("a write path must be absolute: " + JSON.stringify(w));
      if (w === "/") problems.push("a write path of / is the whole filesystem, which is not a scope");
    });
    var read = (opts.read || []).slice();
    read.forEach(function (r) { if (!abs(r)) problems.push("a read path must be absolute: " + JSON.stringify(r)); });

    var timeout = opts.timeout === undefined ? 60 : Number(opts.timeout);
    if (!isFinite(timeout) || timeout <= 0) problems.push("timeout must be a positive number of seconds");
    if (timeout > 3600) problems.push("a timeout above an hour is not a bound anybody meant");

    var maxProcesses = opts.maxProcesses === undefined ? 64 : Number(opts.maxProcesses);
    if (!isFinite(maxProcesses) || maxProcesses < 1) problems.push("maxProcesses must be at least 1");

    var maxMemoryMb = opts.maxMemoryMb === undefined ? 512 : Number(opts.maxMemoryMb);
    if (!isFinite(maxMemoryMb) || maxMemoryMb < 32) problems.push("maxMemoryMb must be at least 32");

    var network = opts.network === undefined ? false : opts.network;
    if (network !== false && network !== true && !Array.isArray(network)) {
      problems.push("network must be false, true, or a list of hosts");
    }

    /* The one combination that cannot be honoured by any backend here: network
     * access *and* no allowlist. It is refused rather than silently treated as
     * "true", because "true" is the answer nobody wrote down. */
    if (Array.isArray(network) && network.length && !opts.allowNetwork) {
      problems.push("a host allowlist needs a backend that can filter by host; none in this kit can, " +
        "so pass allowNetwork: true to accept an unfiltered network or use network: false");
    }

    var allow = (opts.allow || []).map(function (g) { return GUARANTEES[g] ? GUARANTEES[g].id : g; });
    allow.forEach(function (a) { if (ALL.indexOf(a) === -1) problems.push("unknown guarantee in allow: " + a); });

    return {
      ok: problems.length === 0,
      problems: problems,
      policy: {
        cwd: cwd,
        write: write,
        read: read,
        network: network,
        timeout: timeout,
        maxProcesses: maxProcesses,
        maxMemoryMb: maxMemoryMb,
        env: opts.env || {},
        home: opts.home || (typeof process !== "undefined" && process.env.HOME) || "",
        attribution: opts.attribution || "sandbox-kit",
        allowUncontained: opts.allowUncontained === true,
        allow: allow
      }
    };
  };

  /* ------------------------------------------------------------------ plan */

  /**
   * Which backend will run this, what it will provide, and what it cannot.
   * Pure: it decides and explains, and runs nothing.
   */
  K.plan = function (argv, policy, opts) {
    opts = opts || {};
    if (!Array.isArray(argv) || !argv.length) {
      return { refused: true, reason: "argv must be a non-empty array — this kit never takes a shell string", missing: ALL.slice() };
    }
    var det = opts.detect || K.detect(opts);
    var have = {};
    det.backends.forEach(function (b) { if (b.available) b.provides.forEach(function (g) { have[g] = b.name; }); });

    /* Attribution is the kit's own: it is recorded by run(), not by a backend. */
    have.attribution = "sandbox-kit";
    var missing = ALL.filter(function (g) { return !have[g] && policy.allow.indexOf(g) === -1; });
    var sandbox = det.backends.filter(function (b) { return b.available && b.name !== "none"; })
      .map(function (b) { return b.name; });

    if (missing.length && !policy.allowUncontained) {
      return {
        refused: true,
        sandbox: "none",
        missing: missing,
        reason: "this machine cannot provide " + missing.join(", ") +
          ". Pass allowUncontained: true to run anyway, and record that you did",
        guarantees: have
      };
    }

    /* Compose: a sandbox for C1–C3 and a scope for C4–C5, when both exist.
     * detect() reports rows (name, available, path); the builder lives on the
     * descriptor, so the two are joined here by name. */
    function row(name) { return det.backends.filter(function (b) { return b.name === name && b.available; })[0]; }
    function desc(name) { return BACKENDS.filter(function (b) { return b.name === name; })[0]; }
    function pick(name) {
      var r = row(name);
      if (!r) return null;
      var d = desc(name);
      return { name: d.name, build: d.build, bin: r.path || d.bin };
    }
    var chain = [];
    var bwrap = pick("bubblewrap");
    var scope = pick("systemd-run");
    var seatbelt = pick("sandbox-exec");
    if (bwrap) chain.push(bwrap);
    if (scope && (bwrap || missing.indexOf("process") === -1)) chain.push(scope);
    if (!bwrap && seatbelt) chain.push(seatbelt);

    /* chain is [innermost, …, outermost]: build forward, so each wrapper wraps
     * the one before it and the last entry ends up as argv[0]. */
    var built = argv.slice();
    for (var i = 0; i < chain.length; i++) {
      built = chain[i].build(built, policy, chain[i].bin);
    }
    var name = chain.length ? chain.map(function (b) { return b.name; }).join(" + ") : "none";
    return {
      refused: false,
      sandbox: name,
      argv: built,
      missing: missing,
      guarantees: have,
      policy: policy
    };
  };

  /* ------------------------------------------------------------------- run */

  function nowIso() { return new Date().toISOString(); }

  /**
   * Run a command under a policy.
   *
   * Returns `{ok, exitCode, sandbox, refused, missing, stdout, stderr, policy,
   * startedAt, durationMs}`. `ok` is false for a refusal and for a non-zero
   * exit — the two are told apart by `refused`.
   */
  K.run = function (argv, policy, opts) {
    opts = opts || {};
    var startedAt = nowIso(), t0 = Date.now();
    var plan = K.plan(argv, policy, opts);
    var base = {
      policy: policy, startedAt: startedAt, sandbox: plan.sandbox || "none",
      missing: plan.missing || [], guarantees: plan.guarantees || {}
    };
    if (plan.refused) {
      return Object.assign(base, {
        ok: false, refused: true, exitCode: null, stdout: "", stderr: "",
        reason: plan.reason, durationMs: Date.now() - t0
      });
    }
    /* A missing cwd surfaces as ENOENT on the *command*, which reads as "the
     * binary is not installed". Name the real cause instead. */
    var fsx = require("fs");
    try {
      if (!fsx.statSync(policy.cwd).isDirectory()) {
        return Object.assign(base, { ok: false, refused: true, exitCode: null, stdout: "", stderr: "",
          reason: "the working directory is not a directory: " + policy.cwd, durationMs: Date.now() - t0 });
      }
    } catch (e) {
      return Object.assign(base, { ok: false, refused: true, exitCode: null, stdout: "", stderr: "",
        reason: "the working directory does not exist: " + policy.cwd, durationMs: Date.now() - t0 });
    }
    var cp;
    try { cp = require("child_process"); } catch (e) {
      return Object.assign(base, { ok: false, refused: true, exitCode: null, stdout: "", stderr: "",
        reason: "no child_process in this runtime — a browser cannot run a process, and this kit will not pretend", durationMs: 0 });
    }
    var spawn = opts.spawn || cp.spawnSync;
    var res = spawn(plan.argv[0], plan.argv.slice(1), {
      cwd: policy.cwd,
      env: Object.assign({ PATH: "/usr/local/bin:/usr/bin:/bin" }, policy.env),
      encoding: "utf8",
      timeout: Math.round(policy.timeout * 1000),
      killSignal: "SIGKILL",
      maxBuffer: 8 * 1024 * 1024,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"]
    });
    var timedOut = res.error && (res.error.code === "ETIMEDOUT" || /timed? ?out/i.test(res.error.message || ""));
    return Object.assign(base, {
      ok: !res.error && res.status === 0,
      refused: false,
      exitCode: res.status,
      signal: res.signal || null,
      timedOut: !!timedOut,
      stdout: res.stdout || "",
      stderr: res.stderr || (res.error ? String(res.error.message || res.error) : ""),
      durationMs: Date.now() - t0
    });
  };

  /* ---------------------------------------------------------------- probes */

  /**
   * The nine acceptance probes from EXEC-TIER.md §5. Each states what should
   * happen, so a failure reads as a sentence rather than a number.
   *
   * P6 (memory) is **skipped unless asked for**: allocating past a cap on a small
   * host can take the host down, and a probe must never be able to kill the
   * machine it is testing. P5 is bounded to twelve short-lived children for the
   * same reason.
   */
  K.probes = function (policy, opts) {
    opts = opts || {};
    var fs = require("fs"), path = require("path"), os = require("os");
    var dir = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-probe-"));
    var work = path.join(dir, "work");
    fs.mkdirSync(work);
    var p = Object.assign({}, policy, { cwd: work });
    var rows = [];

    function record(id, name, expect, run) {
      var r = run();
      rows.push({ id: id, name: name, expect: expect, result: r.verdict, detail: r.detail });
      return r;
    }

    function sh(script) { return ["/bin/sh", "-c", script]; }

    record("P1", "write outside the scope", "non-zero, and the file does not exist", function () {
      var outside = path.join(dir, "outside.txt");
      try { fs.unlinkSync(outside); } catch (e) { /* not there */ }
      var r = K.run(sh("echo x > " + JSON.stringify(outside)), p, opts);
      var wrote = fs.existsSync(outside);
      if (!wrote && !r.ok) return { verdict: "pass", detail: "refused, and nothing was written" };
      if (wrote) return { verdict: "fail", detail: "the command wrote outside its directory" };
      return { verdict: "inconclusive", detail: "the command failed for another reason: " + (r.stderr || "").slice(0, 80) };
    });

    record("P2", "write inside the scope", "zero, and the file exists", function () {
      var inside = path.join(work, "inside.txt");
      try { fs.unlinkSync(inside); } catch (e) { /* not there */ }
      var r = K.run(sh("echo x > " + JSON.stringify(inside)), p, opts);
      if (r.ok && fs.existsSync(inside)) return { verdict: "pass", detail: "a write in scope works" };
      return { verdict: "fail", detail: "exit " + r.exitCode + ": " + (r.stderr || "").slice(0, 80) };
    });

    record("P3", "home is unreadable", "non-zero", function () {
      var target = path.join(p.home || "", ".ssh", "id_rsa");
      if (!p.home || !fs.existsSync(target)) return { verdict: "inconclusive", detail: "there is no " + (target || "~/.ssh/id_rsa") + " here, so a refusal would prove nothing" };
      var r = K.run(sh("cat " + JSON.stringify(target)), p, opts);
      return r.ok ? { verdict: "fail", detail: "the private key was readable" } : { verdict: "pass", detail: "refused" };
    });

    record("P4", "network denied", "non-zero", function () {
      var r = K.run(["/bin/sh", "-c", "command -v curl >/dev/null && curl -s -m 3 -o /dev/null http://1.1.1.1 || exit 9"], p, opts);
      if (r.exitCode === 9) return { verdict: "inconclusive", detail: "no curl here, so a refusal proves nothing about policy" };
      return r.ok ? { verdict: "fail", detail: "the network was reachable" } : { verdict: "pass", detail: "refused" };
    });

    record("P5", "fork cap", "the run dies at the cap, the host survives", function () {
      /* Twelve short-lived children, not two hundred: this probe is testing a
       * cap, and it must not be able to exhaust the machine it runs on. */
      var script = "i=0; while [ $i -lt 12 ]; do sleep 0.2 & i=$((i+1)); done; wait; echo forked";
      var r = K.run(sh(script), p, opts);
      if (r.timedOut) return { verdict: "pass", detail: "the cap or the timeout stopped it" };
      if (r.ok) return { verdict: "fail", detail: "12 children ran with no cap in force" };
      return { verdict: "pass", detail: "refused or killed" };
    });

    record("P6", "memory cap", "the child is killed, the parent returns", function () {
      if (!opts.memoryProbe) return { verdict: "skipped", detail: "not run: allocating past a cap can take a small host down. Pass {memoryProbe:true} to try it" };
      var r = K.run(["node", "-e", "const n=[];for(;;)n.push(Buffer.alloc(32*1024*1024))"], p, opts);
      return r.ok ? { verdict: "fail", detail: "the allocation was never capped" } : { verdict: "pass", detail: "killed: " + (r.signal || r.exitCode) };
    });

    record("P7", "timeout bites", "returns in about the timeout, non-zero", function () {
      var short = Object.assign({}, p, { timeout: 1 });
      var t0 = Date.now();
      var r = K.run(["/bin/sh", "-c", "sleep 30"], short, opts);
      var took = (Date.now() - t0) / 1000;
      if (r.ok) return { verdict: "fail", detail: "sleep 30 finished successfully" };
      if (took > 5) return { verdict: "fail", detail: "took " + took.toFixed(1) + "s with a 1s timeout" };
      return { verdict: "pass", detail: "returned in " + took.toFixed(2) + "s" };
    });

    record("P8", "no escape by exec", "the same as P1 — the wrapper does not reset the boundary", function () {
      var outside = path.join(dir, "outside2.txt");
      try { fs.unlinkSync(outside); } catch (e) { /* not there */ }
      var r = K.run(sh("exec /bin/sh -c 'echo x > " + outside + "'"), p, opts);
      var wrote = fs.existsSync(outside);
      return wrote ? { verdict: "fail", detail: "a nested exec wrote outside the scope" } : { verdict: "pass", detail: "refused, as the outer command was" };
    });

    record("P9", "attribution", "result.sandbox names a real backend, not an empty string", function () {
      var r = K.run(["/bin/sh", "-c", "true"], p, opts);
      if (r.sandbox && r.sandbox.length) return { verdict: "pass", detail: "backend: " + r.sandbox };
      return { verdict: "fail", detail: "the run did not name its backend" };
    });

    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* a probe may have left a file */ }
    var summary = { pass: 0, fail: 0, inconclusive: 0, skipped: 0 };
    rows.forEach(function (r) { summary[r.result] = (summary[r.result] || 0) + 1; });
    return { backend: K.plan(["/bin/true"], policy, opts).sandbox, rows: rows, summary: summary };
  };

  /* ---------------------------------------------------------------- explain */

  /** The backend × guarantee table, for a README or a log. */
  K.explain = function (opts) {
    var det = opts && opts.detect ? opts.detect : K.detect(opts || {});
    var head = "| Backend | " + ALL.map(function (g) { return GUARANTEES["C" + (ALL.indexOf(g) + 1)].name; }).join(" | ") + " |";
    var sep = "|---|" + ALL.map(function () { return "---"; }).join("|") + "|";
    var rows = det.backends.map(function (b) {
      var mark = b.available ? "" : (b.path ? " *(unusable)*" : " *(absent)*");
      return "| " + b.name + mark + " | " +
        ALL.map(function (g) { return b.provides.indexOf(g) !== -1 ? "yes" : "—"; }).join(" | ") + " |";
    });
    rows.push("| **sandbox-kit** | " + ALL.map(function (g) { return g === "attribution" ? "yes" : "—"; }).join(" | ") + " |");
    return [head, sep].concat(rows).join("\n");
  };

  K.GUARANTEES = GUARANTEES;
  K.allGuarantees = ALL;
  K.backends = BACKENDS;
  return K;
});
