#!/usr/bin/env node
/**
 * Validate the source tree before packing: syntax-check every JavaScript file,
 * the manifest, the locales, the icon, and the bundle patch existence.
 *
 * Plain Node only, so it runs the same way on Linux, macOS and Windows.
 *
 * @module scripts/verify
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isSemver } from './version.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))

/**
 * Fail the verification with one clear message.
 *
 * @param {string} message - Diagnostic.
 * @returns {never} Never returns.
 */
function fail(message) {
  console.error(`verify: ${message}`)
  process.exit(1)
}

/** Every source file that ships or runs at build time. @returns {string[]} */
function sourceFiles() {
  const files = ['index.js', 'client.js']
  for (const entry of readdirSync(join(root, 'lib')).sort()) {
    if (entry.endsWith('.js')) files.push(`lib/${entry}`)
  }
  for (const entry of readdirSync(join(root, 'scripts')).sort()) {
    if (entry.endsWith('.mjs')) files.push(`scripts/${entry}`)
  }
  return files
}

for (const file of sourceFiles()) {
  execFileSync(process.execPath, ['--check', join(root, file)], { stdio: 'inherit' })
}

const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
if (manifest.name !== '@ban-sky/dsh-github') fail('package.json name changed')
if (!isSemver(manifest.version)) fail('package.json version is not semver')
if (!isSemver(manifest.dshVersion)) fail('package.json dshVersion is missing or not semver')
// Version policy: the plugin version is the adapted DSH version, optionally
// followed by a numeric bug-fix suffix (`0.3.0-rc.5.1` for a prerelease DSH
// base, `0.4.0-1` for a stable one) so that every version stays valid SemVer.
const bugfixSeparator = manifest.dshVersion.includes('-') ? '.' : '-'
const bugfixPrefix = `${manifest.dshVersion}${bugfixSeparator}`
let followsPolicy = manifest.version === manifest.dshVersion
if (!followsPolicy && manifest.version.startsWith(bugfixPrefix)) {
  followsPolicy = /^[1-9]\d*$/.test(manifest.version.slice(bugfixPrefix.length))
}
if (!followsPolicy) {
  fail(`package.json version ${manifest.version} does not follow dshVersion ${manifest.dshVersion} (+ bug-fix suffix)`)
}
const expectedRange = `^${manifest.dshVersion}`
if (manifest.engines?.dsh !== expectedRange) {
  fail(`package.json engines.dsh must be ${expectedRange}`)
}
if (typeof manifest.engines?.dsh !== 'string' || manifest.engines.dsh === '') {
  fail('package.json is missing engines.dsh')
}
if (manifest.dsh?.client?.platform !== 'web') fail('package.json is missing dsh.client.platform')
if (manifest.dsh?.bundle?.patch !== './cordis.patch.yml') fail('package.json is missing the bundle patch')
if (!existsSync(join(root, 'cordis.patch.yml'))) fail('cordis.patch.yml is missing')
if (manifest.dshGo?.v !== 1 || !Array.isArray(manifest.dshGo?.contributes?.panels)) {
  fail('package.json is missing the dshGo v1 manifest')
}

const api = readFileSync(join(root, 'lib/github-api.js'), 'utf8')
if (!api.includes(`const USER_AGENT = 'dsh-github/${manifest.version}'`)) {
  fail('lib/github-api.js USER_AGENT does not match package.json version')
}

for (const file of readdirSync(join(root, 'locale')).sort()) {
  if (!file.endsWith('.json')) fail(`locale/${file} is not JSON`)
  const document = JSON.parse(readFileSync(join(root, 'locale', file), 'utf8'))
  if (typeof document?.meta?.title !== 'string' || document.meta.title === '') {
    fail(`locale/${file} has no meta.title`)
  }
  if (typeof document?.meta?.description !== 'string' || document.meta.description === '') {
    fail(`locale/${file} has no meta.description`)
  }
}

const iconPath = join(root, 'icon.svg')
if (!existsSync(iconPath)) fail('icon.svg is missing')
if (!readFileSync(iconPath, 'utf8').includes('<svg')) fail('icon.svg is not an SVG document')
if (statSync(iconPath).size > 256 * 1024) fail('icon.svg exceeds the 256 KiB display limit')

console.log(`verify: OK (${sourceFiles().length} files, ${manifest.name}@${manifest.version})`)
