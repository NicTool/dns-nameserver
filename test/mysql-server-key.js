import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import MysqlSource from '../lib/source/mysql.js'
import PowerdnsDbPublisher from '../lib/publisher/powerdns-db.js'

const DSN = 'mysql://nt:pw@127.0.0.1:3306/nictool'

for (const [name, Klass] of [
  ['MysqlSource', MysqlSource],
  ['PowerdnsDbPublisher', PowerdnsDbPublisher],
]) {
  describe(`${name} serverPublicKey`, () => {
    it('pins the key with a DSN or discrete options', () => {
      for (const opts of [{ dsn: DSN }, { host: '127.0.0.1', user: 'nt' }]) {
        const { connConfig } = new Klass({ ...opts, serverPublicKey: 'PEM' })
        assert.equal(connConfig.serverPublicKey, 'PEM')
      }
    })

    it('leaves it unset without one', () => {
      assert.equal('serverPublicKey' in new Klass({ dsn: DSN }).connConfig, false)
    })
  })
}
