/**
 * Cross-platform proxy discovery for GitHub requests and git.
 *
 * GitHub is unreachable from some macOS/Windows desktops unless traffic goes
 * through the system proxy. Node's built-in `fetch` does not read the system
 * proxy settings, so the plugin resolves them itself:
 *
 * - explicit environment variables (`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`,
 *   `NO_PROXY`, case-insensitive) always win, which is what Docker and CI use;
 * - on macOS, `/usr/sbin/scutil --proxy` supplies the system HTTP/HTTPS proxy
 *   and its exception list;
 * - on Windows, the per-user Internet Settings registry key supplies
 *   `ProxyEnable`, `ProxyServer` and `ProxyOverride`.
 *
 * Only plain HTTP/HTTPS proxies are supported (HTTPS tunnelling via `CONNECT`).
 * PAC files, auto-detect and SOCKS proxies are deliberately not guessed at;
 * set `HTTPS_PROXY` explicitly in that case.
 *
 * @module dsh-github/lib/proxy
 */

import { execFile } from 'node:child_process'
import net from 'node:net'
import tls from 'node:tls'
import https from 'node:https'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** How long a detected system proxy is reused before probing again (ms). */
const SYSTEM_CACHE_TTL_MS = 30000
/** Hard cap for a proxied JSON response. */
const MAX_RESPONSE_BYTES = 16 << 20

/**
 * @typedef {object} ProxyInfo
 * @property {'http:' | 'https:'} protocol - Protocol spoken to the proxy itself.
 * @property {string} host - Proxy host name or IP.
 * @property {number} port - Proxy port.
 * @property {string} authHeader - Pre-built `Proxy-Authorization` value, or ''.
 * @property {string} url - Proxy URL including credentials when present.
 */

let systemCache = { key: '', at: 0, value: null }

/**
 * Forget the cached system-proxy probe.
 *
 * @returns {void}
 */
export function clearProxyCache() {
  systemCache = { key: '', at: 0, value: null }
}

/**
 * Parse one proxy URL. A bare `host:port` is treated as `http://host:port`.
 *
 * @param {unknown} value - Proxy URL.
 * @returns {ProxyInfo | null}
 */
export function parseProxyUrl(value) {
  if (typeof value !== 'string') return null
  let input = value.trim()
  if (input === '') return null
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) input = `http://${input}`
  let url
  try {
    url = new URL(input)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.hostname === '') return null
  const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  let host = url.hostname
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  let credentials = ''
  try {
    credentials = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`
  } catch {
    credentials = ''
  }
  const authHeader =
    url.username !== '' || url.password !== ''
      ? `Basic ${Buffer.from(credentials).toString('base64')}`
      : ''
  return { protocol: url.protocol, host, port, authHeader, url: url.toString() }
}

/**
 * Whether a host matches one `NO_PROXY`-style pattern.
 *
 * Supports `*`, `<local>`, exact hosts, leading-dot suffixes, plain suffixes
 * (`example.com` also covers its subdomains), glob wildcards and IPv4 CIDR.
 *
 * @param {string} hostname - Target host.
 * @param {string} token - One pattern.
 * @param {boolean} simpleHostnames - Also match hosts without a dot.
 * @returns {boolean}
 */
function matchesBypassToken(hostname, token, simpleHostnames) {
  let value = token.trim().toLowerCase()
  if (value === '') return false
  if (value === '*') return true
  if (value === '<local>') return simpleHostnames && !hostname.includes('.')
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
  if (value.startsWith('[')) {
    // [::1]:port
    const end = value.indexOf(']')
    if (end !== -1) value = value.slice(1, end)
  } else if (value.split(':').length === 2 && /^\d+$/.test(value.slice(value.lastIndexOf(':') + 1))) {
    value = value.slice(0, value.lastIndexOf(':'))
  }
  value = value.replace(/\.$/, '')
  if (value === '') return false
  if (value.includes('/')) {
    const [network, bitsText] = value.split('/')
    const bits = Number(bitsText)
    if (
      net.isIPv4(hostname) &&
      net.isIPv4(network) &&
      Number.isInteger(bits) &&
      bits >= 0 &&
      bits <= 32
    ) {
      const size = bits === 0 ? 0 : 0xffffffff & (~0 << (32 - bits))
      const toInt = (ip) => ip.split('.').reduce((acc, part) => ((acc << 8) | Number(part)) >>> 0, 0)
      return (toInt(hostname) & size) === (toInt(network) & size)
    }
    return false
  }
  if (value.includes('*')) {
    const escaped = value.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
    return new RegExp(`^${escaped}$`).test(hostname)
  }
  const suffix = value.startsWith('.') ? value.slice(1) : value
  return hostname === suffix || hostname.endsWith(`.${suffix}`)
}

/**
 * Decide whether a target bypasses the proxy.
 *
 * @param {string} hostname - Target host name.
 * @param {string} noProxy - Comma/space separated bypass list.
 * @param {number} [port] - Target port (patterns may pin one).
 * @param {{simpleHostnames?: boolean}} [options] - Extra bypass flags.
 * @returns {boolean}
 */
export function shouldBypassProxy(hostname, noProxy, port, options = {}) {
  let host = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (host === '') return true
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true
  if (net.isIPv4(host) && host.startsWith('127.')) return true
  const targetPort = Number.isInteger(port) ? port : undefined
  for (const raw of String(noProxy ?? '').split(/[,\s]+/)) {
    let token = raw.trim()
    if (token === '') continue
    let tokenPort
    const portMatch = /:(\d+)$/.exec(token.replace(/^\[[^\]]+\]/, ''))
    if (portMatch !== null && !token.includes('/')) {
      tokenPort = Number(portMatch[1])
      token = token.slice(0, token.length - portMatch[0].length)
    }
    if (tokenPort !== undefined && targetPort !== undefined && tokenPort !== targetPort) continue
    if (matchesBypassToken(host, token, options.simpleHostnames === true)) return true
  }
  return false
}

/**
 * Read the effective proxy settings from an environment object.
 *
 * @param {Record<string, string | undefined>} [env] - Environment.
 * @returns {{httpProxy: ProxyInfo | null, httpsProxy: ProxyInfo | null, noProxy: string, configured: boolean}}
 */
export function resolveEnvProxy(env = process.env) {
  const read = (...keys) => {
    for (const key of keys) {
      const value = env?.[key]
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    }
    return ''
  }
  const http = parseProxyUrl(read('http_proxy', 'HTTP_PROXY'))
  const https = parseProxyUrl(read('https_proxy', 'HTTPS_PROXY'))
  const all = parseProxyUrl(read('all_proxy', 'ALL_PROXY'))
  const noProxy = read('no_proxy', 'NO_PROXY')
  const configured =
    read('http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY') !== ''
  return {
    httpProxy: http ?? all,
    httpsProxy: https ?? http ?? all,
    noProxy,
    configured,
  }
}

/**
 * Parse the output of `scutil --proxy` (macOS).
 *
 * @param {string} text - Command output.
 * @returns {{httpProxy: ProxyInfo | null, httpsProxy: ProxyInfo | null, exceptions: string[], excludeSimpleHostnames: boolean}}
 */
export function parseScutilProxy(text) {
  const values = new Map()
  const exceptions = []
  let inExceptions = false
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!inExceptions && /^ExceptionsList\s*:\s*<array>\s*\{/.test(trimmed)) {
      inExceptions = true
      continue
    }
    if (inExceptions) {
      if (trimmed === '}') {
        inExceptions = false
        continue
      }
      const item = /^\d+\s*:\s*(.+)$/.exec(trimmed)
      if (item !== null) exceptions.push(item[1].trim())
      continue
    }
    const pair = /^([A-Za-z0-9]+)\s*:\s*(.*)$/.exec(trimmed)
    if (pair !== null && pair[2] !== '' && !pair[2].startsWith('<')) values.set(pair[1], pair[2].trim())
  }
  const toUrl = (name, port) => {
    const host = values.get(name)
    if (host === undefined || host === '') return null
    const hostPart = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
    const portText = values.get(port) ?? '80'
    return parseProxyUrl(`http://${hostPart}:${portText}`)
  }
  const httpProxy = values.get('HTTPEnable') === '1' ? toUrl('HTTPProxy', 'HTTPPort') : null
  const httpsProxy = values.get('HTTPSEnable') === '1' ? toUrl('HTTPSProxy', 'HTTPSPort') : null
  return {
    httpProxy,
    // Many users only fill in the HTTP proxy field; it can still tunnel HTTPS.
    httpsProxy: httpsProxy ?? httpProxy,
    exceptions,
    excludeSimpleHostnames: values.get('ExcludeSimpleHostnames') === '1',
  }
}

/**
 * Extract registry values from `reg query` output.
 *
 * @param {string} text - Command output.
 * @returns {Map<string, string>}
 */
export function parseRegistryValues(text) {
  const values = new Map()
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^\s+(\S+)\s+REG_\w+\s+(.*)$/.exec(line)
    if (match !== null) values.set(match[1], match[2].trim())
  }
  return values
}

/**
 * Interpret the Windows Internet Settings proxy values.
 *
 * @param {{proxyEnable?: string, proxyServer?: string, proxyOverride?: string, autoConfigUrl?: string}} values - Registry values.
 * @returns {{httpProxy: ProxyInfo | null, httpsProxy: ProxyInfo | null, exceptions: string[], excludeSimpleHostnames: boolean}}
 */
export function parseWindowsProxy(values) {
  const enabled = /^(?:0x)?1$/i.test(String(values.proxyEnable ?? '').trim())
  const exceptions = String(values.proxyOverride ?? '')
    .split(';')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '' && entry !== '<local>')
  const excludeSimpleHostnames = String(values.proxyOverride ?? '')
    .split(';')
    .some((entry) => entry.trim() === '<local>')
  if (!enabled) {
    return { httpProxy: null, httpsProxy: null, exceptions, excludeSimpleHostnames }
  }
  const server = String(values.proxyServer ?? '').trim()
  if (server === '') {
    return { httpProxy: null, httpsProxy: null, exceptions, excludeSimpleHostnames }
  }
  let httpProxy = null
  let httpsProxy = null
  if (!server.includes('=')) {
    httpProxy = parseProxyUrl(server)
  } else {
    for (const part of server.split(';')) {
      const index = part.indexOf('=')
      if (index <= 0) continue
      const scheme = part.slice(0, index).trim().toLowerCase()
      const value = part.slice(index + 1).trim()
      if (scheme === 'http') httpProxy = parseProxyUrl(value)
      if (scheme === 'https') httpsProxy = parseProxyUrl(value)
    }
  }
  return {
    httpProxy,
    httpsProxy: httpsProxy ?? httpProxy,
    exceptions,
    excludeSimpleHostnames,
  }
}

/**
 * Run a tiny helper command with a timeout and return stdout.
 *
 * @param {string} file - Executable.
 * @param {string[]} args - Arguments.
 * @param {number} timeout - Timeout in ms.
 * @returns {Promise<string>}
 */
async function helperOutput(file, args, timeout) {
  const { stdout } = await execFileAsync(file, args, {
    timeout,
    windowsHide: true,
    maxBuffer: 256 * 1024,
  })
  return String(stdout)
}

/**
 * Detect the OS-level proxy configuration.
 *
 * Returns null for platforms without a supported detector (Linux/Docker rely
 * on environment variables) and never throws.
 *
 * @param {NodeJS.Platform} [platform] - `process.platform`.
 * @returns {Promise<{httpProxy: ProxyInfo | null, httpsProxy: ProxyInfo | null, exceptions: string[], excludeSimpleHostnames: boolean} | null>}
 */
export async function detectSystemProxy(platform = process.platform) {
  try {
    if (platform === 'darwin') {
      const output = await helperOutput('/usr/sbin/scutil', ['--proxy'], 3000)
      return parseScutilProxy(output)
    }
    if (platform === 'win32') {
      const output = await helperOutput(
        'reg',
        [
          'query',
          'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
        ],
        3000,
      )
      const values = parseRegistryValues(output)
      return parseWindowsProxy({
        proxyEnable: values.get('ProxyEnable'),
        proxyServer: values.get('ProxyServer'),
        proxyOverride: values.get('ProxyOverride'),
        autoConfigUrl: values.get('AutoConfigURL'),
      })
    }
  } catch {
    // Detection is best-effort; fall back to a direct connection.
  }
  return null
}

/**
 * @param {NodeJS.Platform} platform - Platform.
 * @returns {Promise<any>}
 */
async function systemProxy(platform) {
  const now = Date.now()
  if (systemCache.key === platform && now - systemCache.at < SYSTEM_CACHE_TTL_MS) {
    return systemCache.value
  }
  const value = await detectSystemProxy(platform)
  systemCache = { key: platform, at: now, value }
  return value
}

/**
 * Resolve the proxy a URL should use, or null for a direct connection.
 *
 * Environment variables take precedence over OS settings. `NO_PROXY`/system
 * exceptions are applied before a proxy is returned.
 *
 * @param {string} targetUrl - Target URL.
 * @param {object} [options] - Resolution options.
 * @param {Record<string, string | undefined>} [options.env] - Environment replacement.
 * @param {NodeJS.Platform} [options.platform] - Platform override.
 * @returns {Promise<ProxyInfo | null>}
 */
export async function proxyForUrl(targetUrl, options = {}) {
  let target
  try {
    target = new URL(targetUrl)
  } catch {
    return null
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return null
  const envConfig = resolveEnvProxy(options.env ?? process.env)
  let config = envConfig
  if (!envConfig.configured) {
    const platform = options.platform ?? process.platform
    const detected = await systemProxy(platform)
    if (detected !== null) {
      const noProxy = [envConfig.noProxy, ...detected.exceptions].filter((entry) => entry !== '').join(',')
      config = {
        httpProxy: detected.httpProxy,
        httpsProxy: detected.httpsProxy,
        noProxy,
        configured: false,
      }
      const port = target.port === '' ? (target.protocol === 'https:' ? 443 : 80) : Number(target.port)
      if (shouldBypassProxy(target.hostname, config.noProxy, port, {
        simpleHostnames: detected.excludeSimpleHostnames,
      })) {
        return null
      }
    }
  } else {
    const port = target.port === '' ? (target.protocol === 'https:' ? 443 : 80) : Number(target.port)
    if (shouldBypassProxy(target.hostname, config.noProxy, port)) return null
  }
  return target.protocol === 'https:' ? config.httpsProxy : config.httpProxy
}

/**
 * Environment overlay that makes `git` use the same proxy as the plugin.
 *
 * Git reads the standard curl variables. Returning `{}` when no proxy applies
 * leaves the inherited environment untouched.
 *
 * @param {string} [targetUrl] - Target URL (defaults to GitHub).
 * @param {object} [options] - Resolution options.
 * @returns {Promise<Record<string, string>>}
 */
export async function proxyEnvForGit(targetUrl = 'https://github.com', options = {}) {
  let proxy = null
  try {
    proxy = await proxyForUrl(targetUrl, options)
  } catch {
    proxy = null
  }
  if (proxy === null) return {}
  return {
    HTTPS_PROXY: proxy.url,
    https_proxy: proxy.url,
    HTTP_PROXY: proxy.url,
    http_proxy: proxy.url,
  }
}

/**
 * Open a TCP (or TLS, for an `https://` proxy) connection to the proxy.
 *
 * @param {ProxyInfo} proxy - Proxy.
 * @param {AbortSignal | undefined} signal - Cancellation.
 * @returns {Promise<net.Socket>}
 */
function connectProxy(proxy, signal) {
  return new Promise((resolve, reject) => {
    const socket =
      proxy.protocol === 'https:'
        ? tls.connect({ host: proxy.host, port: proxy.port, servername: proxy.host })
        : net.connect({ host: proxy.host, port: proxy.port })
    const event = proxy.protocol === 'https:' ? 'secureConnect' : 'connect'
    const cleanup = () => {
      socket.off(event, onReady)
      socket.off('error', onError)
      signal?.removeEventListener('abort', onAbort)
    }
    const onReady = () => {
      cleanup()
      resolve(socket)
    }
    const onError = (error) => {
      cleanup()
      socket.destroy()
      reject(error)
    }
    const onAbort = () => {
      cleanup()
      socket.destroy()
      reject(Object.assign(new Error('proxy connection aborted'), { name: 'AbortError' }))
    }
    socket.once(event, onReady)
    socket.once('error', onError)
    if (signal?.aborted === true) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Build a TLS tunnel through an HTTP proxy (`CONNECT host:443`).
 *
 * @param {ProxyInfo} proxy - Proxy.
 * @param {string} targetHost - Target host.
 * @param {number} targetPort - Target port.
 * @param {AbortSignal | undefined} signal - Cancellation.
 * @returns {Promise<tls.TLSSocket>}
 */
async function connectTunnel(proxy, targetHost, targetPort, signal) {
  const socket = await connectProxy(proxy, signal)
  const authority = targetHost.includes(':') ? `[${targetHost}]:${targetPort}` : `${targetHost}:${targetPort}`
  try {
    await new Promise((resolve, reject) => {
      let buffer = Buffer.alloc(0)
      const cleanup = () => {
        socket.off('data', onData)
        socket.off('error', onError)
        socket.off('close', onClose)
        signal?.removeEventListener('abort', onAbort)
      }
      const onError = (error) => {
        cleanup()
        reject(error)
      }
      const onClose = () => {
        cleanup()
        reject(new Error('the proxy closed the connection before replying'))
      }
      const onAbort = () => {
        cleanup()
        reject(Object.assign(new Error('proxy tunnel aborted'), { name: 'AbortError' }))
      }
      const onData = (chunk) => {
        buffer = Buffer.concat([buffer, chunk])
        const end = buffer.indexOf('\r\n\r\n')
        if (end === -1) return
        cleanup()
        const statusLine = buffer.subarray(0, end).toString('latin1').split('\r\n')[0] ?? ''
        if (!/^HTTP\/1\.[01] 200\b/.test(statusLine)) {
          reject(new Error(`the proxy refused the tunnel: ${statusLine.slice(0, 200)}`))
          return
        }
        const rest = buffer.subarray(end + 4)
        if (rest.length > 0) socket.unshift(rest)
        resolve()
      }
      socket.on('data', onData)
      socket.once('error', onError)
      socket.once('close', onClose)
      if (signal?.aborted === true) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const headers = [
        `CONNECT ${authority} HTTP/1.1`,
        `Host: ${authority}`,
        'Proxy-Connection: keep-alive',
      ]
      if (proxy.authHeader !== '') headers.push(`Proxy-Authorization: ${proxy.authHeader}`)
      socket.write(`${headers.join('\r\n')}\r\n\r\n`)
    })
  } catch (error) {
    socket.destroy()
    throw error
  }
  if (signal?.aborted === true) {
    socket.destroy()
    throw Object.assign(new Error('proxy tunnel aborted'), { name: 'AbortError' })
  }
  return new Promise((resolve, reject) => {
    const tlsSocket = tls.connect({
      socket,
      servername: targetHost,
      ALPNProtocols: ['http/1.1'],
    })
    const cleanup = () => {
      tlsSocket.off('secureConnect', onReady)
      tlsSocket.off('error', onError)
      signal?.removeEventListener('abort', onAbort)
    }
    const onReady = () => {
      cleanup()
      resolve(tlsSocket)
    }
    const onError = (error) => {
      cleanup()
      socket.destroy()
      reject(error)
    }
    const onAbort = () => {
      cleanup()
      tlsSocket.destroy()
      reject(Object.assign(new Error('proxy tunnel aborted'), { name: 'AbortError' }))
    }
    tlsSocket.once('secureConnect', onReady)
    tlsSocket.once('error', onError)
    if (signal?.aborted === true) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * One HTTPS request through a proxy, shaped like a minimal `Response`.
 *
 * Redirects are not followed; like the direct `fetch` path, the token can only
 * ever be sent to the original GitHub URL.
 *
 * @param {string} targetUrl - Absolute HTTPS URL.
 * @param {{method?: string, headers?: Record<string, string>, body?: string, signal?: AbortSignal}} init - Request.
 * @param {ProxyInfo} proxy - Proxy to tunnel through.
 * @returns {Promise<{ok: boolean, status: number, headers: Headers, text: () => Promise<string>}>}
 */
export async function proxiedFetch(targetUrl, init, proxy) {
  const target = new URL(targetUrl)
  if (target.protocol !== 'https:') {
    throw new Error('proxy tunnelling is only implemented for HTTPS targets')
  }
  const signal = init.signal
  const port = target.port === '' ? 443 : Number(target.port)
  const socket = await connectTunnel(proxy, target.hostname, port, signal)
  try {
    const headers = {
      ...(init.headers ?? {}),
      host: target.host,
      connection: 'close',
      'accept-encoding': init.headers?.['accept-encoding'] ?? 'identity',
    }
    if (
      init.body !== undefined &&
      !Object.keys(headers).some((name) => name.toLowerCase() === 'content-length')
    ) {
      headers['content-length'] = String(Buffer.byteLength(init.body))
    }
    return await new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: target.hostname,
          port,
          path: `${target.pathname}${target.search}`,
          method: init.method ?? 'GET',
          headers,
          agent: false,
          createConnection: () => socket,
          signal,
        },
        (response) => {
          const chunks = []
          let size = 0
          response.on('data', (chunk) => {
            size += chunk.length
            if (size > MAX_RESPONSE_BYTES) {
              req.destroy(new Error('the GitHub response was too large'))
              return
            }
            chunks.push(chunk)
          })
          response.on('error', reject)
          response.on('end', () => {
            const headers = new Headers()
            for (const [name, value] of Object.entries(response.headers)) {
              if (Array.isArray(value)) for (const item of value) headers.append(name, item)
              else if (value !== undefined) headers.set(name, value)
            }
            const status = response.statusCode ?? 0
            const text = Buffer.concat(chunks).toString('utf8')
            resolve({
              ok: status >= 200 && status < 300,
              status,
              headers,
              text: async () => text,
            })
          })
        },
      )
      req.on('error', reject)
      if (init.body === undefined) req.end()
      else req.end(init.body)
    })
  } finally {
    socket.destroy()
  }
}
