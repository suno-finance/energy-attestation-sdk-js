# Security Policy

## Supported versions

Security fixes go into the latest release on npm. The latest published version is 1.2.0; once 1.3.0
is published, fixes target 1.3.x and users of older versions should upgrade.

## Reporting a vulnerability

**Do not open a public issue, pull request or discussion for a security vulnerability.**

Report it privately through GitHub: open the repository's **Security** tab and choose
**"Report a vulnerability"** (GitHub private vulnerability reporting). This repository does not
publish a security e-mail address; for anything that cannot go through that form, the security
contact is the repository owner ([suno-finance](https://github.com/suno-finance)).

Please include:

- the SDK version (`npm list energy-attestation-sdk`) and the network (Polygon, Celo, Amoy or a
  custom deployment);
- what an attacker can achieve (for example signing or broadcasting an unintended transaction,
  leaking a private key or Graph API key, or decoding a revert into a misleading error);
- a minimal reproduction, without real private keys or API keys.

## Scope

In scope: the code of this package (`src/`), its build output and its documentation where
following it would lead to an unsafe integration.

Out of scope here: the on-chain contracts and the subgraph, which live in the core repository
([Suno-Finance/energy-attestation-service](https://github.com/Suno-Finance/energy-attestation-service));
report issues there through the same private channel. Third-party dependencies (`ethers`, RPC
providers, The Graph) should be reported to their maintainers.

## Handling

Reports are acknowledged and assessed by the maintainers; fixes are released as a new npm version
and described in the [CHANGELOG](CHANGELOG.md). Please give the maintainers reasonable time to
release a fix before any public disclosure.
