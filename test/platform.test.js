import test from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { expandHome } from '../lib/config.js'
import { assertRepoPath } from '../lib/validate.js'

test('expandHome handles ~, ~/ and Windows ~\\', () => {
  assert.equal(expandHome('~'), homedir())
  assert.equal(expandHome('~/repo'), join(homedir(), 'repo'))
  assert.equal(expandHome('~\\repo'), join(homedir(), 'repo'))
  assert.equal(expandHome('/absolute'), '/absolute')
})

test('assertRepoPath rejects POSIX, Windows drive, drive-relative and UNC paths', () => {
  for (const path of ['/etc/passwd', 'C:\\Users\\x', 'C:/Users/x', 'C:foo', '\\\\server\\share', '//server/share']) {
    assert.throws(() => assertRepoPath(path), /repository-relative/, path)
  }
  assert.equal(assertRepoPath('.github/workflows/ci.yml'), '.github/workflows/ci.yml')
  assert.equal(assertRepoPath('src\\file.js'), 'src\\file.js')
})

test('assertRepoPath rejects traversal', () => {
  assert.throws(() => assertRepoPath('..'), /"\.\."/)
  assert.throws(() => assertRepoPath('a/../b'), /"\.\."/)
})
