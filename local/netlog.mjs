// Outbound connection logger for privacy verification.
//
// Usage: NETLOG_FILE=/abs/netlog.txt NODE_OPTIONS="--import /abs/path/local/netlog.mjs" dsh web --no-open
//
// Preloaded through NODE_OPTIONS, it runs in the dsh process and every Node child that inherits the
// environment, and appends one line per TCP/IPC connect, DNS lookup, and UDP send to NETLOG_FILE.
// It only observes: every call proceeds unchanged. Non-Node children (curl, git, bash) are not seen.
import dgram from 'node:dgram'
import dns from 'node:dns'
import fs from 'node:fs'
import net from 'node:net'

const file = process.env.NETLOG_FILE
if (file) {
  const log = (kind, detail) => {
    fs.appendFileSync(file, `${new Date().toISOString()} pid=${process.pid} ${kind} ${detail}\n`)
  }

  /** Describe the target of `Socket#connect` from public or internally normalized arguments. */
  const describe = (args) => {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0]
    if (first !== null && typeof first === 'object') {
      // TLS sockets pass `path: null`, so only a present path means IPC.
      if (first.path != null) return `ipc:${first.path}`
      return `tcp:${first.host ?? 'localhost'}:${first.port}`
    }
    if (typeof first === 'string' && Number.isNaN(Number(first))) return `ipc:${first}`
    return `tcp:${typeof args[1] === 'string' ? args[1] : 'localhost'}:${first}`
  }

  const connect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (...args) {
    log('connect', describe(args))
    return connect.apply(this, args)
  }

  const lookup = dns.lookup
  dns.lookup = function (hostname, ...rest) {
    log('dns', String(hostname))
    return lookup.call(this, hostname, ...rest)
  }
  const promiseLookup = dns.promises.lookup
  dns.promises.lookup = function (hostname, ...rest) {
    log('dns', String(hostname))
    return promiseLookup.call(this, hostname, ...rest)
  }

  const send = dgram.Socket.prototype.send
  dgram.Socket.prototype.send = function (...args) {
    const address = args.find((value, index) => index > 0 && typeof value === 'string')
    log('udp', String(address ?? 'connected-socket'))
    return send.apply(this, args)
  }
}
