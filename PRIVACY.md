# Privacy

sandbox-kit runs on your machine and sends nothing anywhere.

- No network calls, no telemetry, no accounts.
- It reads the policy you give it and runs the command you name. It records the backend, the
  policy and the exit status **in memory, for the caller** — it writes no log file and ships
  nothing off the machine.
- `probes()` creates a temporary directory under the system temp and removes it. If a probe's own
  command leaves a file behind, the removal is best-effort and the path is the system temp, not
  your working tree.

What the *command* does with the network is a property of the policy and the backend, not of this
kit: with `network: false` and a real backend, the child has no route; with `none`, it has yours.
That is why `result.sandbox` is always named.
