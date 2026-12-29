import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { mysqlConnConfig } from '../lib/mysql-config.js'
import { MysqlSource } from '../lib/source/mysql.js'
import { PowerdnsDbPublisher } from '../lib/publisher/powerdns-db.js'

describe('mysqlConnConfig', () => {
  it('reads the connection from a DSN, decoding escapes', () => {
    assert.deepEqual(
      mysqlConnConfig({ dsn: 'mysql://nt:p%40ss@db.example.com:3307/nt%5Fdb' }),
      {
        host: 'db.example.com',
        port: 3307,
        user: 'nt',
        password: 'p@ss',
        database: 'nt_db',
      },
    )
  })

  it('defaults the port to 3306', () => {
    assert.equal(mysqlConnConfig({ dsn: 'mysql://nt@db/ntdb' }).port, 3306)
    assert.equal(mysqlConnConfig({ host: 'db' }).port, 3306)
  })

  it('lets fields set beside the DSN win', () => {
    const conn = mysqlConnConfig({
      dsn: 'mysql://nt:pw@dsn-host/ntdb',
      host: 'field-host',
      port: '3308',
    })
    assert.deepEqual(
      [conn.host, conn.port, conn.user, conn.database],
      ['field-host', 3308, 'nt', 'ntdb'],
    )
  })

  it('carries ssl and serverPublicKey through', () => {
    const ssl = { ca: 'PEM', rejectUnauthorized: true }
    const conn = mysqlConnConfig({
      dsn: 'mysql://nt@db/ntdb',
      ssl,
      serverPublicKey: 'KEY',
    })
    assert.deepEqual([conn.ssl, conn.serverPublicKey], [ssl, 'KEY'])
  })

  it('refuses DSN parameters, so an ssl option is never dropped', () => {
    assert.throws(
      () => mysqlConnConfig({ dsn: 'mysql://nt:secret@db/ntdb?ssl=true' }),
      (err) =>
        /set them as fields/.test(err.message) &&
        !/secret/.test(`${err.message} ${err.input ?? ''}`),
    )
  })

  it('reports an unparseable DSN without echoing it', () => {
    assert.throws(
      () => mysqlConnConfig({ dsn: 'not a url, secret' }),
      (err) =>
        /not a valid URL/.test(err.message) &&
        err.input === undefined &&
        !/secret/.test(err.message),
    )
  })

  it('reports a malformed escape without echoing the DSN', () => {
    assert.throws(
      () => mysqlConnConfig({ dsn: 'mysql://nt:secret%zz@db/ntdb' }),
      (err) => /percent-encoding/.test(err.message) && !/secret/.test(err.message),
    )
  })

  it('is what MysqlSource and PowerdnsDbPublisher connect with', () => {
    const opts = { dsn: 'mysql://nt:pw@db:3307/ntdb', ssl: { rejectUnauthorized: true } }
    assert.deepEqual(new MysqlSource(opts).connConfig, mysqlConnConfig(opts))
    assert.deepEqual(new PowerdnsDbPublisher(opts).connConfig, mysqlConnConfig(opts))
  })
})
