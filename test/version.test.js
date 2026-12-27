import test from 'node:test'
import assert from 'node:assert/strict'

import {
  compareSemver,
  isSemver,
  nextBugfixVersion,
  parseSemver,
} from '../scripts/version.mjs'

test('isSemver accepts stable and prerelease versions but not loose forms', () => {
  for (const version of ['0.3.0-rc.5', '0.3.0-rc.5.1', '1.2.3', '0.4.0-alpha.1', '1.0.0+build.7']) {
    assert.equal(isSemver(version), true, version)
  }
  for (const version of ['v0.3.0', '0.3', '0.3.0.1', '01.2.3', '', null]) {
    assert.equal(isSemver(version), false, String(version))
  }
})

test('compareSemver orders prereleases before the final release', () => {
  const ordered = [
    '0.3.0-rc.5',
    '0.3.0-rc.5.1',
    '0.3.0-rc.6',
    '0.3.0',
    '0.4.0-alpha.1',
    '0.4.0',
  ]
  for (let index = 1; index < ordered.length; index += 1) {
    assert.ok(compareSemver(ordered[index - 1], ordered[index]) < 0, `${ordered[index - 1]} < ${ordered[index]}`)
    assert.ok(compareSemver(ordered[index], ordered[index - 1]) > 0)
  }
  assert.equal(compareSemver('0.3.0-rc.5', '0.3.0-rc.5'), 0)
})

test('parseSemver returns numeric core and prerelease identifiers', () => {
  assert.deepEqual(parseSemver('0.3.0-rc.5'), {
    major: 0,
    minor: 3,
    patch: 0,
    prerelease: ['rc', 5],
  })
})

test('nextBugfixVersion appends and increments the bug-fix suffix', () => {
  assert.equal(nextBugfixVersion('0.3.0-rc.5', '0.3.0-rc.5'), '0.3.0-rc.5.1')
  assert.equal(nextBugfixVersion('0.3.0-rc.5', '0.3.0-rc.5.1'), '0.3.0-rc.5.2')
  assert.equal(nextBugfixVersion('0.3.0', '0.3.0'), '0.3.0-1')
  assert.equal(nextBugfixVersion('0.3.0', '0.3.0-1'), '0.3.0-2')
  assert.throws(() => nextBugfixVersion('0.3.0-rc.5', '1.3.0'), /does not start with dshVersion/)
})
