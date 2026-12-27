#!/usr/bin/env node
/**
 * Version policy for dsh-github.
 *
 * The plugin version mirrors the DSH version it was adapted for; each bug fix
 * for the same DSH version appends a numeric suffix. When the DSH version has
 * a prerelease part the suffix becomes another prerelease identifier (`.N`),
 * otherwise it is a `-N` prerelease identifier; both forms stay valid SemVer
 * (a fourth numeric component such as `0.4.0.1` would not be):
 *
 *   DSH 0.3.0-rc.5  →  0.3.0-rc.5     (initial adaptation)
 *   bug fix #1      →  0.3.0-rc.5.1
 *   bug fix #2      →  0.3.0-rc.5.2
 *   DSH 0.3.0       →  0.3.0          (bug-fix suffix resets)
 *   bug fix #1      →  0.3.0-1
 *
 * Commands:
 *   node scripts/version.mjs update-dsh [--target X.Y.Z]
 *       Read the official npm `latest` dist-tag and, when it is newer than
 *       `dshVersion`, update package.json (version, dshVersion, engines.dsh),
 *       the User-Agent constant and the README install references.
 *   node scripts/version.mjs bump-bugfix
 *       Append or increment the bug-fix suffix for the current DSH version.
 *
 * Plain Node only; no npm packages are needed.
 *
 * @module scripts/version
 */

import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { proxyForUrl, proxiedFetch } from '../lib/proxy.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const REGISTRY_URL = 'https://registry.npmjs.org/@deepseek-ai/dsh'

/** SemVer 2.0.0 grammar (https://semver.org/). */
export const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

/**
 * @param {unknown} value - Candidate version.
 * @returns {boolean}
 */
export function isSemver(value) {
  return typeof value === 'string' && SEMVER_PATTERN.test(value)
}

/**
 * Parse the comparable parts of a SemVer string.
 *
 * @param {string} version - SemVer string.
 * @returns {{major: number, minor: number, patch: number, prerelease: (string | number)[]}}
 */
export function parseSemver(version) {
  const match = SEMVER_PATTERN.exec(version)
  if (match === null) throw new Error(`not a semver version: ${version}`)
  const prerelease = match[4] === undefined
    ? []
    : match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part))
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease }
}

/**
 * SemVer precedence comparison (`a` vs `b`).
 *
 * @param {string} a - First version.
 * @param {string} b - Second version.
 * @returns {number} Negative, zero or positive.
 */
export function compareSemver(a, b) {
  const left = parseSemver(a)
  const right = parseSemver(b)
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] - right[key]
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0
  if (left.prerelease.length === 0) return 1
  if (right.prerelease.length === 0) return -1
  const length = Math.max(left.prerelease.length, right.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const l = left.prerelease[index]
    const r = right.prerelease[index]
    if (l === undefined) return -1
    if (r === undefined) return 1
    if (l === r) continue
    if (typeof l === 'number' && typeof r === 'number') return l - r
    if (typeof l === 'number') return -1
    if (typeof r === 'number') return 1
    return l < r ? -1 : 1
  }
  return 0
}

/**
 * Update the version references in the two READMEs without touching unrelated
 * text (for example the DSH version in the requirements section).
 *
 * @param {string} text - README contents.
 * @param {string} oldVersion - Previous plugin version.
 * @param {string} newVersion - New plugin version.
 * @returns {string}
 */
function rewriteReadme(text, oldVersion, newVersion) {
  const escaped = oldVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text
    .replace(new RegExp(`(@ban-sky/dsh-github@)${escaped}(?=[\\s\`'"])`, 'g'), `$1${newVersion}`)
    .replace(new RegExp(`(gh release download v)${escaped}(?=\\s)`, 'g'), `$1${newVersion}`)
    .replace(new RegExp(`(tar -xzf dsh-github-)${escaped}(\\.tgz)`, 'g'), `$1${newVersion}$2`)
}

/**
 * Update only the DSH version mention in the requirements/upgrade prose.
 *
 * @param {string} text - README contents.
 * @param {string} oldDshVersion - Previous DSH version.
 * @param {string} newDshVersion - New DSH version.
 * @returns {string}
 */
function rewriteReadmeDshVersion(text, oldDshVersion, newDshVersion) {
  const escaped = oldDshVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.replace(new RegExp(`(DSH\\s+)${escaped}(?=[\\s，。,.])`, 'g'), `$1${newDshVersion}`)
}

/**
 * Apply a new plugin version to package.json and the User-Agent constant.
 *
 * @param {string} version - New plugin version.
 * @returns {Promise<{oldVersion: string, oldDshVersion: string, manifest: any}>}
 */
async function writeVersion(version) {
  if (!isSemver(version)) throw new Error(`version is not valid semver: ${version}`)
  const manifestPath = join(root, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const oldVersion = manifest.version
  const oldDshVersion = manifest.dshVersion
  manifest.version = version
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  for (const file of ['README.md', 'README.zh.md']) {
    const path = join(root, file)
    const text = await readFile(path, 'utf8')
    await writeFile(path, rewriteReadme(text, oldVersion, version))
  }
  const apiPath = join(root, 'lib/github-api.js')
  const api = await readFile(apiPath, 'utf8')
  const nextApi = api.replace(
    /const USER_AGENT = 'dsh-github\/[^']*'/,
    `const USER_AGENT = 'dsh-github/${version}'`,
  )
  if (nextApi === api) throw new Error('could not find the USER_AGENT constant')
  await writeFile(apiPath, nextApi)
  return { oldVersion, oldDshVersion, manifest }
}

/**
 * Move the manifest to a new DSH adaptation. The bug-fix suffix resets.
 *
 * @param {string} target - New DSH version.
 * @returns {Promise<{changed: boolean, version: string, previousDshVersion: string}>}
 */
export async function updateDshVersion(target) {
  if (!isSemver(target)) throw new Error(`target DSH version is not valid semver: ${target}`)
  const manifestPath = join(root, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const previousDshVersion = manifest.dshVersion
  if (!isSemver(previousDshVersion)) throw new Error('package.json dshVersion is missing or invalid')
  if (compareSemver(target, previousDshVersion) <= 0) {
    return { changed: false, version: manifest.version, previousDshVersion }
  }
  const { oldVersion, oldDshVersion, manifest: nextManifest } = await writeVersion(target)
  nextManifest.dshVersion = target
  nextManifest.engines = { ...nextManifest.engines, dsh: `^${target}` }
  await writeFile(manifestPath, `${JSON.stringify(nextManifest, null, 2)}\n`)
  for (const file of ['README.md', 'README.zh.md']) {
    const path = join(root, file)
    const text = await readFile(path, 'utf8')
    await writeFile(path, rewriteReadmeDshVersion(text, oldDshVersion, target))
  }
  return { changed: true, version: target, previousVersion: oldVersion, previousDshVersion }
}

/**
 * Compute the next bug-fix version for a DSH adaptation.
 *
 * @param {string} dshVersion - Adapted DSH version.
 * @param {string} current - Current plugin version.
 * @returns {string}
 */
export function nextBugfixVersion(dshVersion, current) {
  if (!isSemver(dshVersion) || !isSemver(current)) throw new Error('package.json versions are invalid')
  const prerelease = dshVersion.includes('-')
  if (current === dshVersion) return prerelease ? `${dshVersion}.1` : `${dshVersion}-1`
  const separator = prerelease ? '.' : '-'
  if (current.startsWith(`${dshVersion}${separator}`)) {
    const suffix = current.slice(dshVersion.length + 1)
    if (!/^\d+$/.test(suffix) || Number(suffix) < 1) {
      throw new Error(`unexpected bug-fix suffix: ${suffix}`)
    }
    return `${dshVersion}${separator}${Number(suffix) + 1}`
  }
  throw new Error(`version ${current} does not start with dshVersion ${dshVersion}`)
}

/**
 * Append or increment the bug-fix suffix on the current adaptation.
 *
 * @returns {Promise<{changed: boolean, version: string}>}
 */
export async function bumpBugfix() {
  const manifestPath = join(root, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const dshVersion = manifest.dshVersion
  const current = manifest.version
  const next = nextBugfixVersion(dshVersion, current)
  if (!isSemver(next)) throw new Error(`next version is invalid: ${next}`)
  const { oldVersion } = await writeVersion(next)
  return { changed: true, version: next, previousVersion: oldVersion }
}

/**
 * Ask the npm registry for the official `latest` DSH version.
 *
 * @returns {Promise<string>}
 */
export async function fetchLatestDshVersion() {
  const init = {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
    signal: AbortSignal.timeout(30000),
  }
  const proxy = await proxyForUrl(REGISTRY_URL)
  const response = proxy === null ? await fetch(REGISTRY_URL, init) : await proxiedFetch(REGISTRY_URL, init, proxy)
  if (!response.ok) {
    throw new Error(`npm registry returned HTTP ${response.status}`)
  }
  const document = JSON.parse(await response.text())
  const latest = document?.['dist-tags']?.latest
  if (!isSemver(latest)) {
    throw new Error(`npm registry returned an invalid latest version: ${String(latest)}`)
  }
  return latest
}

/**
 * Parse `update-dsh` flags.
 *
 * @param {string[]} argv - Arguments after the command.
 * @returns {{target?: string}}
 */
function parseUpdateArgs(argv) {
  /** @type {{target?: string}} */
  const options = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--target') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error('--target needs a version')
      options.target = value
      index += 1
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  return options
}

async function main() {
  const [command, ...rest] = process.argv.slice(2)
  if (command === 'update-dsh') {
    const options = parseUpdateArgs(rest)
    const target = options.target ?? (await fetchLatestDshVersion())
    const result = await updateDshVersion(target)
    if (result.changed) {
      console.log(`dsh-github: adapted to DSH ${result.version} (was ${result.previousDshVersion}, plugin ${result.previousVersion})`)
    } else {
      console.log(`dsh-github: already adapted to DSH ${result.previousDshVersion}; official version ${target} is not newer`)
    }
    return
  }
  if (command === 'bump-bugfix') {
    const result = await bumpBugfix()
    console.log(`dsh-github: bumped plugin version to ${result.version}`)
    return
  }
  console.error('usage: node scripts/version.mjs <update-dsh [--target X.Y.Z] | bump-bugfix>')
  process.exitCode = 2
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
