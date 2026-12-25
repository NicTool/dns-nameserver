// Over TCP without TLS, a caching_sha2_password login after a MySQL restart
// needs the server's RSA key, which mysql2 won't fetch over plain TCP. On the
// local machine the server's socket avoids that.
import fs from 'node:fs'
import path from 'node:path'

import mysql from 'mysql2/promise'

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1'])

// where MySQL and MariaDB packages put the server socket: Debian, Ubuntu and
// Arch; RHEL; MacPorts. Homebrew and FreeBSD use /tmp, which trustedSocket
// refuses, so those need socketPath set.
export const SOCKET_PATHS = [
  '/run/mysqld/mysqld.sock',
  '/var/run/mysqld/mysqld.sock',
  '/var/lib/mysql/mysql.sock',
  '/opt/local/var/run/mysql8/mysqld.sock',
  '/opt/local/var/run/mariadb/mysqld.sock',
]

/**
 * A socket only the server can have made. A socket counts as a secure
 * channel, so the password goes to whoever listens; in a world-writable
 * directory such as /tmp, anyone can listen once the server's socket is gone,
 * and a pool connects again long after this check. lstat, so a planted
 * symlink isn't one.
 */
export function trustedSocket(file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isSocket()) return false
  const dir = fs.statSync(path.dirname(file), { throwIfNoEntry: false })
  return Boolean(dir) && (dir.mode & 0o002) === 0
}

// Over a socket, these let in the OS user of the same name whatever the
// password, so a DSN naming root would get root if NicTool runs as root.
const refusePeerAuth = (name) => () => {
  throw new Error(`refusing ${name} peer authentication over a discovered socket`)
}
const NO_PEER_AUTH = {
  auth_socket: refusePeerAuth('auth_socket'),
  unix_socket: refusePeerAuth('unix_socket'),
}

/** The server socket to try for a loopback host with no socket or TLS set. */
export function localSocket(cfg, exists = trustedSocket) {
  if (
    process.platform === 'win32' ||
    cfg.socketPath ||
    cfg.ssl ||
    !LOOPBACK.has(cfg.host)
  )
    return
  return SOCKET_PATHS.find(exists)
}

/**
 * cfg with the local server's socket, if one reaches the server on the
 * configured port and lets this user in; otherwise cfg as it is. MySQL keeps
 * user@localhost (socket) and user@127.0.0.1 (TCP) as separate accounts.
 */
export async function viaLocalSocket(cfg) {
  const socketPath = localSocket(cfg)
  if (!socketPath) return cfg
  // never with the cleartext plugin, which would send the password as is
  const conn = await mysql
    .createConnection({
      ...cfg,
      socketPath,
      connectTimeout: 4000,
      authPlugins: NO_PEER_AUTH,
    })
    .catch(() => undefined)
  if (!conn) return cfg
  try {
    const [[{ port }]] = await conn.query('SELECT @@port AS port')
    return port === Number(cfg.port ?? 3306)
      ? { ...cfg, socketPath, authPlugins: NO_PEER_AUTH }
      : cfg
  } catch {
    return cfg
  } finally {
    await conn.end().catch(() => conn.destroy())
  }
}
