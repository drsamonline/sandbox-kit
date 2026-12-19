# sandbox-kit

<!-- visual:start -->
<p align="center">
  <img src="assets/readme/card.svg" alt="sandbox-kit: Offline-first, open source - no account, no telemetry." width="100%">
</p>
<!-- visual:end -->

[![test](https://github.com/drsamonline/sandbox-kit/actions/workflows/test.yml/badge.svg)](https://github.com/drsamonline/sandbox-kit/actions/workflows/test.yml)
[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE)

**Run an untrusted command with a stated blast radius — or refuse.** Zero dependencies, one file.
The JavaScript implementation of the contract in Samhati's
[`docs/EXEC-TIER.md`](https://github.com/drsamonline/Samhati/blob/main/docs/EXEC-TIER.md), for
`pico`'s actions and any Node host that turns text into a process.

## The one rule

**A backend that cannot provide a guarantee says so, and the run is refused rather than quietly
degraded.** `result.sandbox === "none"` is a legal answer and it is visible, because a caller that
believes it is contained and is not has lost the only thing a sandbox was for.

```js
const Sandbox = require("./sandbox-kit.js");

const { ok, policy, problems } = Sandbox.policy({ cwd: "/tmp/work", timeout: 30, network: false });
const r = Sandbox.run(["python3", "task.py"], policy);

r.refused    // true — nothing ran, because this machine cannot provide C4
r.reason     // "this machine cannot provide write, read, network, …"
r.missing    // ["write","read","network","process","resources","identity"]
r.sandbox    // "none"
```

```sh
node cli.js --detect      # which backends WORK here (each one proved), and what each provides
node cli.js --explain     # the backend × guarantee table
node cli.js --probes      # the nine acceptance probes, with a sentence each
node cli.js --cwd /tmp/work --timeout 30 -- python3 task.py        # exit 3: refused
node cli.js --cwd /tmp/work --allow-uncontained -- python3 task.py # exit 0/1: it ran, and said how
```

## The seven guarantees

| | Guarantee | Means | Who provides it |
|---|---|---|---|
| C1 | write scope | writes succeed inside the working directory only | bubblewrap, sandbox-exec |
| C2 | read scope | `$HOME` and the credential stores are not readable | bubblewrap, sandbox-exec |
| C3 | network | denied by default, an allowlist per invocation | bubblewrap, sandbox-exec |
| C4 | process | no escape from the tree, and a fork bomb is capped | systemd-run scope (`TasksMax`) |
| C5 | resources | wall-clock timeout, memory cap | systemd-run scope (`MemoryMax`) + the kit's own timeout |
| C6 | identity | a uid/gid distinct from the caller | bubblewrap's user namespace |
| C7 | attribution | the run records the backend, the policy and the status | **this kit**, always |

C4 and C5 are why a run can be **composed**: `systemd-run --scope --property=TasksMax=64 … bwrap …`.
Neither tool is a sandbox on its own, and the kit builds the chain rather than pretending one
binary does everything.

## Verified

```
node test-node.js    94 passed, 0 failed   # policy, detect, plan, refusal, run, probes, explain
node test-cli.js     22 passed, 0 failed   # the exit codes, which are the contract
```

The suite asserts the **argv it builds** — `--unshare-net` when the network is denied, `--bind cwd`
for the write scope, `--ro-bind /etc`, `--clearenv`, `--die-with-parent`, the `--` terminator, the
`systemd-run` properties — against a stubbed `PATH`, so the command construction is checked on a
machine that has neither binary.

## The probes, on this machine — and what they mean

`node cli.js --probes`, backend `none`:

| Probe | Result | Why |
|---|---|---|
| P1 write outside the scope | **fail** | the command wrote outside its directory — there is nothing to stop it |
| P2 write inside the scope | pass | a write in scope works |
| P3 home unreadable | inconclusive | there is no `~/.ssh/id_rsa` here, so a refusal would prove nothing |
| P4 network denied | inconclusive | no `curl` on this machine, so a refusal proves nothing about policy |
| P5 fork cap | **fail** | twelve children ran with no cap in force |
| P6 memory cap | skipped | not run unless asked: allocating past a cap can take a small host down |
| P7 timeout | pass | returned in 1.00 s with a 1 s timeout |
| P8 no escape by `exec` | **fail** | a nested `exec` wrote outside the scope, exactly as P1 did |
| P9 attribution | pass | the backend is named, and it says `none` |

**3 pass · 3 fail · 2 inconclusive · 1 skipped.** The failures are the three guarantees a backend
provides; the two inconclusive results are probes refusing to be flattered. This differs from the
baseline recorded in Samhati's spec on **one** probe: that run marked P8 a pass, reading "same as
P1" as "consistent with P1"; this one reads it as "the same test", so on `none` both fail. The
stricter reading is the one that cannot be mistaken for containment.

**P5 is deliberately twelve children, not two hundred.** A probe must not be able to exhaust the
machine it is testing — the lesson that cost this project 4,096 zombies once already.

## Honest limits

- **bubblewrap and systemd-run are not installed in this sandbox**, so their argv is verified and
  their behaviour is not. That is stated rather than glossed: the kit can be *wrong about
  bubblewrap* and its own tests would still pass. Running `--probes` on a machine that has the
  binaries is the check, and it is one command.
- **"Available" means "proved", since 1.1.0.** `prove()` runs the backend's smallest command, so a
  `systemd-run` that is installed and refuses every scope is reported as present-and-refused
  rather than available. A backend whose probe cannot even be started is reported as unproven,
  not as broken: an EACCES on the binary is not evidence about the sandbox.
- **No host-level network allowlist.** `network: ["pypi.org"]` is refused rather than accepted,
  because no backend here can filter by host; accepting it would be a promise nobody keeps.
- **Windows is not implemented.** AppContainer + a Job object is the design in the spec; a Node
  kit cannot create either without a native module, and a native module is a dependency. The
  backend table marks it absent and the run refuses.
- **C6 identity needs a user namespace**, which some kernels disable. Where it is missing, the run
  is refused like any other missing guarantee.
- **This is a blast-radius control, not a boundary against a determined adversary.** Kernel
  exploits and side channels are out of scope, and claiming otherwise would be the exact dishonesty
  the refusal rule exists to prevent.

## Licence

PolyForm Noncommercial 1.0.0. (c) 2026 Dr Sohil Momin.
