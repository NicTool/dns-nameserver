import mysql from 'mysql2/promise'

import { powerdnsRdata, powerdnsSoa } from '../powerdns-rdata.js'
import { ownerFqdn } from '../zone-name.js'
import Publisher from './base.js'

const num = (value, fallback) =>
  Number.isFinite(Number(value)) ? Number(value) : fallback

function parseDsn(dsn) {
  const u = new URL(dsn)
  return {
    host: u.hostname,
    port: Number(u.port) || 3306,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, ''),
  }
}

/**
 * PowerdnsDbPublisher – writes zones into a PowerDNS gmysql backend.
 *
 * This is the push model: NicTool owns the data and copies it into PowerDNS's
 * own `domains`/`records` tables, which PowerDNS serves without knowing NicTool
 * exists. The alternative is the pull model — `nt-powerdns`, the pipe backend,
 * which leaves the data in NicTool and answers PowerDNS live. Pick one; they
 * share the rdata mapping but not the deployment.
 *
 * Each zone is replaced inside a transaction, so a failure part-way leaves
 * PowerDNS serving the previous contents rather than a half-written zone.
 *
 * Domains it writes carry `account` (default "nictool"). A domain with that
 * account that a publish leaves out is removed, and only those: the database
 * may hold zones PowerDNS gets from elsewhere.
 */
export class PowerdnsDbPublisher extends Publisher {
  constructor(opts = {}) {
    super(opts)
    const { dsn, host, port, user, password, database, serverPublicKey } = opts
    this.connConfig = {
      ...(dsn ? parseDsn(dsn) : { host, port: port ?? 3306, user, password, database }),
      ...(serverPublicKey && { serverPublicKey }),
    }
    // NATIVE: PowerDNS serves the zone without AXFR replication, which is what
    // NicTool-as-source-of-truth wants.
    this.domainType = opts.domainType ?? 'NATIVE'
    this.account = opts.account ?? 'nictool'
    this.pool = null
  }

  async connect() {
    if (!this.pool) {
      this.pool = mysql.createPool({
        ...this.connConfig,
        waitForConnections: true,
        connectionLimit: 4,
      })
    }
    return this.pool
  }

  async disconnect() {
    const pool = this.pool
    this.pool = null
    await pool?.end()
  }

  async publish(zones) {
    const pool = await this.connect()
    let recordCount = 0
    const skipped = []

    for (const [apex, { zone, records }] of zones) {
      recordCount += await this._publishZone(pool, apex, zone, records, skipped)
    }
    const removed = await this._removeUnpublished(pool, new Set(zones.keys()))

    const artifacts = {
      kind: 'powerdns-db',
      zoneCount: zones.size,
      recordCount,
      removed,
      skipped,
    }
    this.emit('published', artifacts)
    return artifacts
  }

  async _publishZone(pool, apex, zone, records, skipped = []) {
    const rows = this._rowsFor(apex, zone, records, skipped)
    const conn = await pool.getConnection()

    try {
      await conn.beginTransaction()

      const [found] = await conn.query('SELECT id FROM domains WHERE name = ?', [apex])
      let domainId = found[0]?.id
      if (domainId === undefined) {
        const [res] = await conn.query(
          'INSERT INTO domains (name, type, account) VALUES (?, ?, ?)',
          [apex, this.domainType, this.account],
        )
        domainId = res.insertId
      } else {
        await conn.query('UPDATE domains SET account = ? WHERE id = ?', [
          this.account,
          domainId,
        ])
      }

      await conn.query('DELETE FROM records WHERE domain_id = ?', [domainId])
      if (rows.length) {
        await conn.query(
          'INSERT INTO records (domain_id, name, type, content, ttl, prio, disabled, auth) VALUES ?',
          [rows.map((r) => [domainId, r.name, r.type, r.content, r.ttl, r.prio, 0, 1])],
        )
      }

      await conn.query('UPDATE domains SET notified_serial = ? WHERE id = ?', [
        num(zone?.serial, 1),
        domainId,
      ])

      await conn.commit()
      return rows.length
    } catch (err) {
      await conn.rollback().catch(() => {})
      throw err
    } finally {
      conn.release()
    }
  }

  async _removeUnpublished(pool, published) {
    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()
      const [owned] = await conn.query(
        'SELECT id, name FROM domains WHERE account = ? FOR UPDATE',
        [this.account],
      )
      const gone = owned.filter((d) => !published.has(d.name))
      if (gone.length) {
        const ids = gone.map((d) => d.id)
        await conn.query('DELETE FROM records WHERE domain_id IN (?)', [ids])
        await conn.query('DELETE FROM domains WHERE id IN (?)', [ids])
      }
      await conn.commit()
      return gone.map((d) => d.name)
    } catch (err) {
      await conn.rollback().catch(() => {})
      throw err
    } finally {
      conn.release()
    }
  }

  /** NicTool has no SOA record — it lives in the zone's columns — so synthesize one. */
  _rowsFor(apex, zone, records, skipped = []) {
    const defaultTtl = num(zone?.ttl, 3600)
    const rows = [
      {
        name: apex,
        type: 'SOA',
        content: powerdnsSoa(zone, apex, records),
        ttl: defaultTtl,
        prio: null,
      },
    ]

    for (const rec of records) {
      if (rec.deleted) continue
      const type = String(rec.type ?? '').toUpperCase()
      if (type === 'SOA') continue

      const owner = ownerFqdn(rec, apex)
      try {
        const { content, prio } = powerdnsRdata(rec)
        rows.push({ name: owner, type, content, ttl: num(rec.ttl, defaultTtl), prio })
      } catch (err) {
        // The file publishers comment a bad record out and keep the zone; there
        // is no file to comment here, so report it on the artifacts instead.
        skipped.push({
          zone: apex,
          owner,
          type,
          message: String(err.message).split('\n')[0],
        })
      }
    }
    return rows
  }
}

export default PowerdnsDbPublisher
