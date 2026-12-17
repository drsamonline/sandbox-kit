# Changelog

## 1.0.1 — 2026-12-17

**`detect()` now proves a backend runs, and the suite no longer depends on the machine
it runs on.**

`detect()` reported a backend when its binary was on `PATH`. That is not the same thing.
`systemd-run` is installed on every GitHub runner and cannot start a transient scope
there — *"Access denied as the requested operation requires interactive authentication"*
— and `bwrap` is installed on hosts where user namespaces are disabled. So `run()` went
into a wrapper that refused, and the `Test` job has been red since the kit landed
(62 passed / 9 failed).

- **`detect()` probes.** Each backend is run once, on `/bin/true`, through the same tool
  it would wrap a command with; a row is `available` only if that answered 0. A row that
  is installed but unusable carries `probed: true` and `why` — the backend's own first
  line of complaint. `{ probe: false }` keeps the PATH-only answer for a caller that
  only wants the table, and `explain()` keeps the two facts apart: `*(absent)*` for a
  backend that is not installed, `*(unusable)*` for one that is.
- **The no-backend cases inject the detection they mean.** Nine of them are about the
  path a machine with no sandbox takes; they relied on the runner having none. `plan()`
  already took `{ detect }` and `run()`/`probes()` pass options through, so they now
  inject `bare` (an empty PATH).
- **The CLI test no longer claims which backend this machine has** — only that one is
  named, so a runner with `bwrap` and a laptop with none are both green.

Proved: `test-node.js` 62 → **80 passed / 0 failed**, `test-cli.js` 22 passed. Two
mutations, each red on its own assertion: point the no-backend cases at a detection that
HAS backends (the CI condition) and **10** go red, the first four being the CI failures
verbatim; make `detect()` stop believing the probe and 2 go red.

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
