# Changelog

[English](CHANGELOG.md) | [中文](CHANGELOG.zh.md)

All notable changes to this plugin are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [0.3.0-rc.5] - 2026-12-27

### Changed

- **New version scheme: adapted DSH version + bug-fix suffix.** This release
  replaces `1.3.0` with `0.3.0-rc.5`; bug fixes for the same DSH version use
  `0.3.0-rc.5.1`, `0.3.0-rc.5.2`, … (for a stable DSH base the suffix is a
  pre-release identifier, `0.4.0-1`, keeping versions valid SemVer).
  `package.json` now records `dshVersion`,
  `engines.dsh` is `^0.3.0-rc.5`, and the User-Agent is
  `dsh-github/0.3.0-rc.5`.
- `@deepseek-ai/dsh` is followed through npm's `latest` tag. While the 0.4 line
  is still a pre-release the adaptation stays on the official latest
  `0.3.0-rc.5`.

### Fixed

- **macOS login timeout.** GitHub requests (device flow and REST) and git
  clone/pull/push now use the macOS system proxy read from `scutil --proxy`,
  and the Windows per-user Internet Settings proxy, when no proxy environment
  variable is set. Environment variables (`HTTPS_PROXY`, `HTTP_PROXY`,
  `ALL_PROXY`, `NO_PROXY`, lowercase preferred) still win, which also makes
  the Docker/CI setup work out of the box. HTTP/HTTPS proxies are tunneled
  through `CONNECT`; PAC, auto-detect and SOCKS are not guessed at.
- Requests time out after 30 seconds and report `network-timeout`, with
  localized English/Chinese guidance to check the network or configure a proxy
  instead of only a generic connection error.

### Added

- A zero-dependency proxy module and unit tests for proxy URL parsing,
  `NO_PROXY`/exception matching, environment resolution and macOS/Windows
  system-proxy parsing.
- `scripts/version.mjs` (`update-dsh` and `bump-bugfix`) and the daily
  `update-dsh` workflow: it checks the official npm `latest` version, updates
  the version/engines/User-Agent/README references, runs the checks and
  releases through the reusable release workflow.
- Windows/Docker compatibility coverage in the README and proxy tests.

## [1.3.0] - 2026-12-26

### Added

- **DSH 0.3.0-rc.5 support.** `engines.dsh` now covers the 0.3.0 release
  candidates (`>=0.2.1-rc.2 <0.4.0-0`). The Host APIs this plugin uses —
  `authorization.registerFlow`, `credentials`, `connection.fetch.register`,
  `tools.register(tool)` and the client slot registration — are unchanged in
  0.3.0-rc.5.
- **macOS and Windows host support.** `~\` is expanded like `~/`; repository
  paths reject Windows drive-relative (`C:foo`) and UNC forms; the tarball
  builder runs on Windows (`tar` is invoked with `cwd` instead of `-C`).
- A CI workflow (`verify` + `test`) on Ubuntu, macOS and Windows.

### Changed

- User-Agent is `dsh-github/1.3.0`.
- Added `verify`, `test`, `pack` and `check:artifact` npm scripts; no runtime
  dependency was added.

## [1.2.0] - 2026-11-25

### Added

- **A Repositories panel in the DSH GO app.** It lists the account's GitHub
  repositories (12 at most; tapping a row clones it into the current session
  folder) and the checkouts already on the machine (branch, ahead/behind, change
  count). Reachable from the GitHub panel's "Repositories" button.
- **A composer status strip.** One line above the message box reads
  `@account · branch · N changed` (24 characters at most), or says why it cannot
  (`signed out`, `waiting for authorization`, `no session`, `not a repo`,
  `cannot read state`). Tapping it opens the GitHub panel.
- **Two session actions**, Pull and Push for the current session folder, in the
  session details "Info" tab.
- Both panels and the strip honor the app locale: Chinese in a Chinese app,
  English elsewhere. Without the `list` component the Repositories panel falls
  back to a text summary; without `form`/`textField` the GitHub panel keeps its
  buttons and drops the input fields, as before.

### Changed

- `engines` now declares `node >=22.19` and `dsh >=0.2.1-rc.2 <0.3.0-0`, the
  range this plugin is verified against (DSH 0.2.2 changed nothing the plugin
  calls: `authorization`, `credentials`, `connection.fetch` and the client slot
  API are unchanged, and a failing client entry now degrades instead of aborting
  boot).
- User-Agent is `dsh-github/1.2.0`.

## [1.1.1] - 2026-11-10

### Fixed

- **The Web UI could fail to boot while this plugin was installed.** The client
  bundle registered itself under the module id `dsh-github`, but the loader
  builds its row id from the package name, `@ban-sky/dsh-github`. The merge in
  1.1.0 made the mismatch fatal: a host that still had the pre-rename row in its
  module table queued the same bundle twice, so the second execution threw
  `duplicate factory registration for "dsh-github"` and every module after it in
  that batch (including the plugin itself) failed to load. The bundle now
  registers as `@ban-sky/dsh-github`, matching the package name. Hosts that were
  already showing the stale `dsh-github` row also need a restart of `dsh web` to
  drop it.
- User-Agent is `dsh-github/1.1.1`.

## [1.1.0] - 2026-11-10

### Changed

- **One installation package instead of two.** Releases used to attach
  `dsh-github-<version>.tgz` (Web UI only) and
  `dsh-github-<version>-dsh-go.tgz` (plus the DSH GO surface), which meant
  everyone had to know which host they were on. `scripts/pack.mjs` now builds a
  single `dsh-github-<version>.tgz` that carries the Web UI, the `dshGo` v1
  manifest and `lib/dsh-go.js`; `index.js` imports that module only after a host
  provides the `dshGo` service, so Web and desktop hosts still never load it.
  `SHA256SUMS.txt` lists that one file.
- The `1.1.0` package supersedes both 1.0.0 artifacts. Installing it over an
  older copy of the same bundle keeps the `github` plugin row single.
- User-Agent is `dsh-github/1.1.0`.

## [1.0.0] - 2026-11-10

### Added

- **Workflow files are a supported commit target.** Creating, updating and
  deleting files under `.github/workflows` through `commit` (with `push`) is
  verified end to end against a live repository, both with the default
  "stage everything" mode and with an explicit `files` list. Deleting a workflow
  works either when the removal is already staged (`git rm`) or when it is only
  present in the working tree and `add -A` picks it up.
- The README documents the three cases with the exact actions to call.

### Changed

- Version 1.0.0 marks the feature set as stable: sign-in, repository creation,
  cloning, local and session-folder status, pull, fetch, commit, push and the
  agent tool have all been exercised against the real GitHub API.
- User-Agent is `dsh-github/1.0.0`.

## [0.4.2] - 2026-11-10

### Removed

- **The plugin is no longer adapted to a plugin market.** The `market/` listing
  files and the submission notes are gone, and the README no longer explains how
  to publish into the DSH GO market. The `dshGo` v1 manifest, the DSH GO panel
  (`lib/dsh-go.js`) and the two Release packages stay: installing from npm or
  from a Release works exactly as before.

## [0.4.1] - 2026-11-09

### Fixed

- **Workflow files can be pushed.** Sign-in now requests the `workflow` scope
  together with `repo`, so `git push` no longer fails with "refusing to allow an
  OAuth App to create or update workflow ... without `workflow` scope" when a
  commit touches `.github/workflows`.
- Tokens granted by older releases only carry `repo`. The settings page and the
  DSH GO panel now detect the missing scope, explain that pushes touching
  workflow files will be refused, and offer a one-click re-authorization. The
  account, the settings file and every local repository are left untouched.
- A push refused for that reason now reports `workflow-scope-missing` with an
  actionable hint instead of the generic `push-rejected`.

## [0.4.0] - 2026-11-08

### Changed

- **The npm package is now `@ban-sky/dsh-github`.** The DSH GO market only lists
  exact npm versions, and the plain `dsh-github` name already belongs to another
  publisher on npm. GitHub Release packages install exactly as before; if you
  installed 0.3.0 through `install_bundle` under the old name, remove that
  package first, because the `github` plugin row cannot be mounted twice.
- `package.json` no longer sets `private` and declares
  `publishConfig.access: public`, so the package can be published.

### Added

- **DSH GO market metadata.** `dshGo.minApp` is `1.0.13`, and
  `market/dsh-go-market.json` is the entry to submit to
  [ccch1mneyyy/dsh-go-market](https://github.com/ccch1mneyyy/dsh-go-market)
  (copy it to `plugins/@ban-sky__dsh-github.json` there).
- The release workflow publishes the tagged version to npm when the `NPM_TOKEN`
  secret exists, with provenance; without the secret it warns and still uploads
  the GitHub Release assets.

## [0.3.0] - 2026-11-08

### Added

- **Two installation packages per release.** `scripts/pack.mjs` builds both from
  this one source tree and `.github/workflows/release.yml` attaches them to the
  GitHub Release when a `v*` tag is pushed: `dsh-github-<version>.tgz` for DSH
  Web / desktop (Web UI only) and `dsh-github-<version>-dsh-go.tgz` for the DSH
  GO phone app. The web package omits `lib/dsh-go.js` and the `dshGo` manifest,
  which `index.js` loads on demand, so neither artifact carries dead code.
- **DSH GO native surface.** On hosts that provide the `dshGo` service the plugin
  now registers a native panel (account state, device-code sign-in, Agent-tool
  switch, and refresh/fetch/pull/push/commit/clone/publish for the session
  folder) plus three composer entries that take the Client ID, the commit message
  and `owner/name` from the message box. Both surfaces share one service
  instance, so the credential record and the settings file stay single-sourced;
  hosts without `dshGo` are unchanged.
- Native form inputs are only drawn when the app advertises the `form` and
  `textField` components; otherwise the panel explains the composer entries,
  because a form nobody can type into is worse than no form.

## [0.2.1] - 2026-11-08

### Fixed

- **Mobile composer button.** On narrow screens (viewport ≤ 640px) the GitHub
  button now collapses to a 26px branch icon instead of squeezing its label
  into a vertical column. The label stays in the DOM as visually hidden text so
  the control keeps its accessible name, and `flex:none` + `white-space:nowrap`
  stop the pill from being squashed in any narrow container.
- **Expired token in the session panel.** When the stored token has expired the
  dock now shows the sign-in hint instead of action buttons that would all fail
  with `token-invalid`.
- The dialog uses tighter padding and a taller max height on phones.

## [0.2.0] - 2026-11-06

### Added

- **Session folder actions.** A GitHub button above the composer operates on the
  current session's working directory: clone `owner/name` into `<session>/<name>`,
  create a repository and publish the folder (`git init -b main`, origin,
  commit, push), pull (`--ff-only`), update (`git fetch --prune`), commit, and
  push.
- The client sends only a `sessionId`; the Host resolves the directory through
  the `agents` and `workingDirectory` services, re-validates it with `realpath`,
  and rejects unknown or inactive sessions with `session-not-found`.
- A folder that is not itself a repository is used only when it contains exactly
  one immediate child repository (the one just cloned); with several children
  the plugin refuses to guess.

### Fixed

- `runGit` now passes an explicit `cwd` to the subprocess service, which
  requires one. Without it every git call failed in the live runtime with
  `Cannot read properties of undefined (reading 'includes')`.
- Pull/push/commit refuse to run inside the wrong repository and never touch a
  remote that carries embedded credentials.

## [0.1.0] - 2026-11-05

### Added

- Initial release: GitHub device-flow sign-in through the DSH authorization and
  credential services, a `Settings → GitHub` page (sign-in, repository list,
  create, clone into the clone root, local clone status, pull, commit, push),
  and an optional `github` agent tool.
- Security baseline: the access token lives only in the DSH credential store,
  reaches git through the child environment with an inline credential helper,
  all paths and remotes are validated host-side, and every error is redacted.
