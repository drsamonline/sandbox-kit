# Changelog

## 1.0.1 — 2026-12-16

**A wrapper that will not start is a refusal, not the command's exit code.**

`Test` has been red since 2026-12-16T04:51Z with 9 of 71 checks failing from one
cause, and the same failure took app-builder's `test (sandbox-kit)` job down with it:

```
FAIL  a run on this machine works  — Failed to start transient scope unit: Access denied as the
      requested operation requires interactive authentication.
FAIL  stdout is captured  — got "" want "hello"
FAIL  the exit code is reported  — got 1 want 0
FAIL  the backend is named, even when it is none  — got "bubblewrap + systemd-run" want "none"
```

Two separate defects, both about *what a test may assume*:

- **`run()` folded a wrapper's refusal into the command's own result.** `systemd-run --scope`
  cannot start on a non-interactive runner (GitHub's `ubuntu-latest` is one), and the kit
  answered `ok: false, exitCode: 1, stdout: ""` — indistinguishable from `echo` having run
  and failed. `refused` already means "nothing ran"; a stderr matching the scope refusal now
  sets it, with a reason that names the wrapper. A command that really failed is still a
  failure, which the suite checks in the same place.
- **The run and probe checks measured the host's inventory, not the kit.** They asserted
  `sandbox === "none"` — true on the machine they were written on, false on any runner with
  `bwrap` and `systemd-run` on `PATH`. They now pass a named `detect`, so what they measure is
  the kit's behaviour; the host's own backends get a check that only asserts the invariant that
  matters ("works, or says it refused").

73 → 75 checks, all green. The two new checks are red without the fix and green with it, and
the refusal is reproduced with a spawn that answers exactly what systemd answered, so the test
does not depend on which binaries a host has.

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
