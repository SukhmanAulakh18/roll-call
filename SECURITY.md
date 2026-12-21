# Security policy

## Supported versions

No release has been published. Only the `main` branch is supported.

## Reporting a vulnerability

Please report privately with GitHub's **Report a vulnerability** button on the repository's Security tab. Do not open a public issue for a security problem.

Include:

- what the problem is and what it lets an attacker do
- steps or a minimal test that reproduces it
- the commit you tested and your environment

We aim to acknowledge a report within 7 days. That is a goal, not a guarantee.

## Scope

Roll Call is a reference implementation. The gateway in this repo is not a hardened security boundary: production should front agents with agentgateway or an equivalent (ADR-001). Reports about the gateway, the kill and probe path, receipts, admission and the policy bundle are in scope. The threat model is in [exec-pack/threat-model.md](exec-pack/threat-model.md), and the known gaps are listed under "Honest limits" in the README.
