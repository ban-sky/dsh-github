import test from 'node:test'
import assert from 'node:assert/strict'

import {
  parseProxyUrl,
  parseRegistryValues,
  parseScutilProxy,
  parseWindowsProxy,
  resolveEnvProxy,
  shouldBypassProxy,
} from '../lib/proxy.js'

test('parseProxyUrl accepts HTTP(S) proxies, bare host:port and credentials', () => {
  assert.deepEqual(parseProxyUrl('http://127.0.0.1:7890'), {
    protocol: 'http:',
    host: '127.0.0.1',
    port: 7890,
    authHeader: '',
    url: 'http://127.0.0.1:7890/',
  })
  assert.equal(parseProxyUrl('127.0.0.1:7890')?.port, 7890)
  assert.equal(parseProxyUrl('https://proxy.example:8443')?.protocol, 'https:')
  const auth = parseProxyUrl('http://user:p%40ss@proxy.example:3128')
  assert.equal(auth?.authHeader, `Basic ${Buffer.from('user:p@ss').toString('base64')}`)
  assert.equal(parseProxyUrl('http://[::1]:8080')?.host, '::1')
})

test('parseProxyUrl rejects unsupported or malformed values', () => {
  for (const value of ['socks5://127.0.0.1:1080', 'socks4://x:1', 'not a url', '', 'http://', null]) {
    assert.equal(parseProxyUrl(value), null, String(value))
  }
})

test('shouldBypassProxy handles loopback, suffixes, globs, ports and CIDR', () => {
  assert.equal(shouldBypassProxy('localhost', ''), true)
  assert.equal(shouldBypassProxy('127.8.9.10', ''), true)
  assert.equal(shouldBypassProxy('api.github.com', ''), false)
  assert.equal(shouldBypassProxy('api.github.com', 'github.com'), true)
  assert.equal(shouldBypassProxy('api.github.com', '.github.com'), true)
  assert.equal(shouldBypassProxy('example.com', 'example.com'), true)
  assert.equal(shouldBypassProxy('unrelated.example', 'example.com'), false)
  assert.equal(shouldBypassProxy('api.example.com', '*.example.com'), true)
  assert.equal(shouldBypassProxy('api.example.com', 'nope.invalid'), false)
  assert.equal(shouldBypassProxy('10.1.2.3', '10.0.0.0/8'), true)
  assert.equal(shouldBypassProxy('11.1.2.3', '10.0.0.0/8'), false)
  assert.equal(shouldBypassProxy('api.github.com', 'api.github.com:443', 443), true)
  assert.equal(shouldBypassProxy('api.github.com', 'api.github.com:8443', 443), false)
  assert.equal(shouldBypassProxy('foo', '<local>', undefined, { simpleHostnames: true }), true)
  assert.equal(shouldBypassProxy('foo', '<local>', undefined, { simpleHostnames: false }), false)
  assert.equal(shouldBypassProxy('foo.internal', '<local>', undefined, { simpleHostnames: true }), false)
})

test('resolveEnvProxy prefers lowercase names and supports ALL_PROXY fallback', () => {
  const configured = resolveEnvProxy({
    HTTPS_PROXY: 'http://upper:1',
    https_proxy: 'http://lower:2',
    no_proxy: 'localhost,example.com',
  })
  assert.equal(configured.httpsProxy?.host, 'lower')
  assert.equal(configured.httpsProxy?.port, 2)
  assert.equal(configured.noProxy, 'localhost,example.com')
  assert.equal(configured.configured, true)

  const all = resolveEnvProxy({ ALL_PROXY: 'http://all:3' })
  assert.equal(all.httpsProxy?.port, 3)
  assert.equal(all.httpProxy?.port, 3)

  const empty = resolveEnvProxy({ NO_PROXY: 'localhost' })
  assert.equal(empty.configured, false)
  assert.equal(empty.httpsProxy, null)
})

test('parseScutilProxy reads macOS HTTP/HTTPS proxies and exceptions', () => {
  const scutil = `<dictionary> {
  ExceptionsList : <array> {
    0 : localhost
    1 : *.local
  }
  ExcludeSimpleHostnames : 1
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 0
}
`
  const parsed = parseScutilProxy(scutil)
  assert.equal(parsed.httpProxy?.host, '127.0.0.1')
  assert.equal(parsed.httpProxy?.port, 7890)
  assert.equal(parsed.httpsProxy?.port, 7890, 'HTTPS falls back to the HTTP proxy')
  assert.equal(parsed.excludeSimpleHostnames, true)
  assert.deepEqual(parsed.exceptions, ['localhost', '*.local'])

  const explicitHttps = parseScutilProxy(`HTTPSEnable : 1
HTTPSPort : 8443
HTTPSProxy : secure.proxy
HTTPEnable : 1
HTTPPort : 7890
HTTPProxy : 127.0.0.1
`)
  assert.equal(explicitHttps.httpsProxy?.host, 'secure.proxy')
  assert.equal(explicitHttps.httpsProxy?.port, 8443)
})

test('parseScutilProxy ignores disabled proxies', () => {
  const parsed = parseScutilProxy(`HTTPEnable : 0
HTTPPort : 7890
HTTPProxy : 127.0.0.1
HTTPSEnable : 0
`)
  assert.equal(parsed.httpProxy, null)
  assert.equal(parsed.httpsProxy, null)
})

test('parseWindowsProxy handles enable flag, per-scheme servers and <local>', () => {
  const values = parseRegistryValues(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    http=proxy.local:8080;https=proxy.local:8443
    ProxyOverride    REG_SZ    <local>;*.internal;10.*
`)
  assert.equal(values.get('ProxyEnable'), '0x1')
  const parsed = parseWindowsProxy({
    proxyEnable: values.get('ProxyEnable'),
    proxyServer: values.get('ProxyServer'),
    proxyOverride: values.get('ProxyOverride'),
  })
  assert.equal(parsed.httpProxy?.port, 8080)
  assert.equal(parsed.httpsProxy?.port, 8443)
  assert.equal(parsed.excludeSimpleHostnames, true)
  assert.deepEqual(parsed.exceptions, ['*.internal', '10.*'])

  const bare = parseWindowsProxy({ proxyEnable: '1', proxyServer: 'proxy.local:3128' })
  assert.equal(bare.httpsProxy?.port, 3128)

  const disabled = parseWindowsProxy({ proxyEnable: '0', proxyServer: 'proxy.local:3128' })
  assert.equal(disabled.httpsProxy, null)
})
