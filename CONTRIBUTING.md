# Contributing to heimro

Thank you for your interest in Heimro. This repository is **source-available** under the
[PolyForm Noncommercial License 1.0.0](LICENSE), not open source
([ADR-0032](docs/adr/0032-polyform-noncommercial-license.md)). Contributions are welcome under the
rules below.

## License of your contribution (inbound rule)

- You license your contribution under the **MIT License** – to the licensor (Required Notice in
  [`LICENSE`](LICENSE)) and to everyone. The repository as a whole stays under PolyForm
  Noncommercial 1.0.0 (outbound). MIT lets the licensor ship your contribution under the
  repository's terms and relicense it later without asking you again.
- Your MIT copyright and permission notice is kept: it is recorded in `CONTRIBUTORS.md` at the
  repository root (created with the first accepted outside contribution) and shipped with the app
  together with the third-party license notices.
- There is no contributor license agreement to sign.

## Developer Certificate of Origin (sign-off)

Every commit of an outside contribution carries a sign-off line under the
[Developer Certificate of Origin 1.1](https://developercertificate.org/):

```text
Signed-off-by: Your Name <your.email@example.com>
```

`git commit -s` adds it. By signing off you certify that you wrote the change or otherwise have
the right to submit it under the MIT License. A pull request with a commit that lacks the sign-off
is not merged. You may use your GitHub `noreply` address in the sign-off and in your commits.

## No personal data

Heimro keeps people's homes, photos and invoices on their own device. Please keep it that way on
GitHub too: do **not** post real photos, invoices, addresses, phone numbers or screenshots with
real data in issues, pull requests, comments or test data. Use synthetic data only, and remove
location data from images. Anything personal goes to the maintainer privately (see
[`SECURITY.md`](SECURITY.md) for the private channel).

## How changes get in

- Changes reach `main` only through a pull request; `main` is protected and squash-merged.
- Before you open a pull request, run `pnpm format:check`, `pnpm typecheck`, `pnpm test` and
  `pnpm guard` (see [`README.md`](README.md) → "Getting started").
- Pull requests are written in German or English; code, commit messages and documentation are in
  English. PR titles follow Conventional Commits (`fix(home-core): …`).
- Read [`CLAUDE.md`](CLAUDE.md) for the project's rules (data integrity first, tests, ADRs). An
  agent team works in this repository; it does not review or merge outside pull requests – the
  maintainer does.
- Workflows of first-time outside contributors run only after the maintainer approves them.

## Security issues

Please do not open a public issue for a vulnerability. Follow [`SECURITY.md`](SECURITY.md).
