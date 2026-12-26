#!/usr/bin/env node
/**
 * Check the packed tarball produced by `scripts/pack.mjs`.
 *
 * Extracts it into a temporary directory and asserts the shipped entries and
 * the manifest inside it, using only Node plus the system `tar`.
 *
 * @module scripts/check-artifact
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const tarball = join(root, 'dist', `dsh-github-${manifest.version}.tgz`)

/**
 * Fail the check with one clear message.
 *
 * @param {string} message - Diagnostic.
 * @returns {never} Never returns.
 */
function fail(message) {
  console.error(`check-artifact: ${message}`)
  process.exit(1)
}

const work = mkdtempSync(join(tmpdir(), 'dsh-github-check-'))
try {
  execFileSync('tar', ['-xzf', tarball, '-C', work], { stdio: 'inherit' })
  const shipped = ['index.js', 'client.js', 'cordis.patch.yml', 'lib/dsh-go.js', 'lib/service.js', 'locale/zh.json', 'locale/en.json', 'package.json']
  for (const name of shipped) {
    try {
      readFileSync(join(work, 'package', name))
    } catch {
      fail(`package/${name} is missing from the tarball`)
    }
  }
  const inside = JSON.parse(readFileSync(join(work, 'package', 'package.json'), 'utf8'))
  if (inside.version !== manifest.version) fail('packed version differs from package.json')
  if (inside.dshGo?.v !== 1) fail('packed manifest lost dshGo')
  if (inside.dsh?.bundle?.patch !== './cordis.patch.yml') fail('packed manifest lost the bundle patch')
  console.log(`check-artifact: OK (dsh-github-${manifest.version}.tgz)`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
