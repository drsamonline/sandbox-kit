# Changelog

## 1.0.1 — 2026-12-17

**The suite no longer depends on the machine it runs on.**

Nine of the Node tests are about the path a machine with **no** sandbox takes: the
run is refused, or it runs uncontained and is labelled `none`, and probe P1 must FAIL
because nothing refused the write. They relied on the test machine having no backend.
A GitHub runner ships `bwrap` **and** `systemd-run`, so on CI all nine took a different
branch — `FAIL the backend is named, even when it is none — got "bubblewrap + systemd-run"
want "none"` — and the `Test` job has been red since the kit landed.

`plan()` already took `{ detect }`; `run()` and `probes()` pass their options through to
it. The no-backend cases now inject the detection they mean (`bare`, an empty PATH)
instead of hoping, and three assertions were added: this machine's own detection is
named without asserting which answer it gives, its rows must come from the kit's own
table, and a run is always either attributed to a backend or refused with a reason.

Proved by mutation, locally: pointing the same cases at a detection that HAS backends
(the CI condition) turns **10** red, the first four being the CI failures verbatim;
the suite is 75 passed / 0 failed and `test-cli.js` 22 passed.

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
