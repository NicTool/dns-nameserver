/**
 * mysql2 connection settings from a store or publisher config: a DSN
 * (mysql://user:pass@host:port/database) and/or the fields themselves. A field
 * set beside the DSN wins, as it does in @nictool/api's config. Errors never
 * carry the DSN: it holds the password.
 */
export function mysqlConnConfig({
  dsn,
  host,
  port,
  user,
  password,
  database,
  ssl,
  serverPublicKey,
} = {}) {
  const fields = Object.fromEntries(
    Object.entries({ host, port, user, password, database }).filter(
      ([, v]) => v !== undefined && v !== '',
    ),
  )
  const conn = { ...fromDsn(dsn), ...fields }
  conn.port = Number(conn.port) || 3306
  if (ssl !== undefined) conn.ssl = ssl
  if (serverPublicKey) conn.serverPublicKey = serverPublicKey
  return conn
}

function fromDsn(dsn) {
  if (!dsn) return {}
  let u
  try {
    u = new URL(dsn)
  } catch {
    throw new Error(
      'mysql DSN is not a valid URL; percent-encode reserved characters in the password',
    )
  }
  // Options such as ssl go beside the DSN as fields; dropping one here would
  // connect without it.
  if (u.search)
    throw new Error(
      'mysql DSN parameters are not supported; set them as fields (e.g. ssl)',
    )
  const decode = (v) => {
    try {
      return decodeURIComponent(v) || undefined
    } catch {
      throw new Error('mysql DSN has a malformed percent-encoding')
    }
  }
  return Object.fromEntries(
    Object.entries({
      host: u.hostname,
      port: u.port || undefined,
      user: decode(u.username),
      password: decode(u.password),
      database: decode(u.pathname.replace(/^\//, '')),
    }).filter(([, v]) => v !== undefined && v !== ''),
  )
}
