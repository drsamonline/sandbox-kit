# Security

## What this kit is

A blast-radius control. It decides whether a command may run and, where the machine allows, builds
the command line that contains it. It is **not** a boundary against a determined adversary with a
kernel exploit, and it does not claim to be — see *Honest limits* in the README.

## The design rules that are enforced

- **Never a shell.** Every command is an argv array. `shell: false` is passed explicitly to
  `spawnSync`, and a caller that hands over a string is refused rather than split.
- **A refusal is not a run.** When a guarantee cannot be met, nothing is executed and
  `refused === true`. A caller can tell a refusal (exit 3 in the CLI) from a failing command
  (exit 1), which is the whole point.
- **Attribution is always recorded**, including for an uncontained run: the backend, the policy,
  the start time and the duration. `allowUncontained: true` is the only way past a refusal, and it
  is in the policy object the result carries.
- **The probes cannot hurt the host.** P5 forks twelve short-lived children, not two hundred. P6,
  the memory probe, is skipped unless explicitly asked for, because allocating past a cap on a small
  machine can take the machine down. A probe that can kill its own host is a denial of service with
  a nice name.

## What a caller must still do

Choose a policy that matches the risk. This kit cannot tell whether `cwd` is a scratch directory or
`/etc`, and it will bind whatever absolute path you name. It refuses `/` and relative paths, and
nothing more.

## Reporting

Email **sohilmomin2000@gmail.com** with the subject `[SECURITY] sandbox-kit`. Please do not open a
public issue for a vulnerability.
