# Changelog

## 1.1.0 — 2026-12-19

**A backend that is installed is not a backend that works — detection now proves it.**

On 2026-12-16 the GitHub runner ran this kit's suite and got **9 failures** out of 71, every one
of them downstream of a single sentence:

    Failed to start transient scope unit: Access denied as the requested operation requires
    interactive authentication.

`systemd-run` is on that runner's PATH, so `detect()` said `available: true`, `plan()` put it in
the chain, and every `run()` after it failed — including the tests that only pass on a machine
with *no* backend. The kit was reporting a capability it had found rather than one it had.

- `prove(name)` — runs the backend's own smallest command (`bwrap --ro-bind / / -- true`,
  `systemd-run --quiet --scope --collect -- /bin/true`) and reports `{ok, ran, exitCode, argv,
  reason}`. A backend that runs its probe and exits non-zero is **present and refused**, which is
  a different fact from absent, and the sentence it said is carried in `reason`.
- A probe that cannot even be **started** (ENOENT, EACCES) proves nothing and is *not* held
  against the backend — an unstartable stub is not evidence of a broken sandbox.
- `detect({prove: true})` marks a present-but-refusing backend `available: false`, keeps
  `proof_reason`, and reports `proved: true`. `detect()` with no options is unchanged: a PATH
  probe, as documented.
- `plan()` proves by default (`prove: false` opts out), never puts a refused backend in the chain,
  and carries `unproven: [sentence]` — the refusal reason now names the backend and what it said.
- `run()` surfaces `unproven` on its result, so a run that fell back to `none` says why.
- `cli.js --detect` proves too, and prints **REFUSED** rather than `available` for a backend that
  is installed and refuses.
- **The private `/tmp` no longer lands on the working directory.** The guard compared for equality
  with `/tmp`, so a cwd of `/tmp/foo/bar` — every test in this kit's own suite — still got
  `--tmpfs /tmp`, and bwrap answered `Can't chdir to /tmp/…/work: No such file or directory`.
  The test is now "under /tmp", with the separator, so `/tmpx` is not mistaken for `/tmp`.
- **The suite stops asserting this machine.** Three probe cases ("on a machine with no backend…")
  and the `sandbox === "none"` assertion now pass an explicit no-backend `detect`, or assert that
  the backend is *named*. They were reading the host's toolchain and calling it a contract.

Tests: 89 assertions, green here, and green again with a `systemd-run` that denies on PATH —
the exact condition that produced the 9 failures. The same case without the fix: `sandbox=
systemd-run, ok=false, "Access denied…"`.

## Unreleased — 2026-12-19

**The kit has the landing page every sibling already published, and the suite holds it.**

- `docs/index.html` — one file, drawn from this README, fetching nothing: no external
  script, no external stylesheet, no remote image. The estate page-guard reported this
  repository MISSING landing while web-kit, game-kit, art-kit, audio-kit, export-kit,
  widgets-kit and print-kit all publish one.
- `test-node.js` — 7 assertions on the page, so a deletion or a CDN reference turns the
  kit's own suite red rather than being found by the next estate sweep.

## 1.0.0 — 2026-12-16

**The seven guarantees from Samhati's `EXEC-TIER.md`, as a zero-dependency Node kit.**

- `policy()` — resolves defaults and refuses the incoherent: a relative cwd, `cwd: "/"`, a write
  path of `/`, a zero or hour-long timeout, a memory cap under 32 MB, a host allowlist no backend
  can honour, an unknown guarantee in `allow`.
- `detect()` — which backends exist, and what each provides. A probe of `PATH`, never a promise.
- `plan()` — which backend will run this, the exact argv, and **which guarantees are missing**.
  Refuses when a guarantee cannot be met; `allowUncontained: true` runs anyway and labels the run.
- `run()` — executes with `spawnSync`, no shell, a timeout that kills, and `result.sandbox` naming
  the backend. `refused` and `exitCode !== 0` are different facts and are reported as such.
- `probes()` — P1–P9 from the spec, each with a sentence, plus a summary.
- `explain()` — the backend × guarantee table.
- `cli.js` — `--detect`, `--explain`, `--probes`, and a run with exit 0/1/2/**3** (refused).

### Found and fixed before 1.0.0

| Defect | How it was found |
|---|---|
| The wrapper chain was built outermost-first, so `bwrap` wrapped `systemd-run` instead of the scope containing the sandbox | asserting the exact argv, not that a chain existed |
| `--tmpfs /tmp` was mounted **after** `--bind /tmp /tmp`, wiping the working directory the policy had just granted | reading the built argv for a policy whose cwd was `/tmp` |
| `detect()` returns rows and `plan()` needed descriptors, so `chain[i].build is not a function` | the first test run |
| A missing working directory surfaced as `ENOENT` on the command, which reads as "the binary is not installed" | a test whose cwd was never created |

### Recorded, not fixed

The probe baseline on a machine with no backend is **3 pass · 3 fail · 2 inconclusive · 1 skipped**.
Samhati's run recorded 4 pass, reading P8 ("same as P1") as a pass when P1 failed. This kit reads it
as the same test, so both fail. The difference is deliberate and is in the README.
