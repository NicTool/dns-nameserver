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

// PowerDNS reserves X- metadata kinds for its users and ignores them.
const CLAIM = 'X-NICTOOL-NAMESERVER'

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
 * Domains it writes carry `account` (default "nictool"); one with another
 * account is skipped. Several NicTool nameservers may publish into one
 * database, so each claims its zones in domainmetadata, and a domain is removed
 * only when a publish drops the last claim.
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
    this.nameserverId = opts.nameserverId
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

  async publish(zones, { nameserverId = this.nameserverId } = {}) {
    const pool = await this.connect()
    const claimant = String(nameserverId ?? 0)
    let recordCount = 0
    const skipped = []
    const published = new Set()

    for (const [apex, { zone, records }] of zones) {
      const written = await this._publishZone(
        pool,
        apex,
        zone,
        records,
        skipped,
        claimant,
      )
      if (written === null) continue
      recordCount += written
      published.add(apex)
    }
    const removed = await this._releaseUnpublished(pool, published, claimant)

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

  /** The rows written, or null for a domain another account holds. */
  async _publishZone(pool, apex, zone, records, skipped, claimant) {
    const rows = this._rowsFor(apex, zone, records, skipped)
    const conn = await pool.getConnection()

    try {
      await conn.beginTransaction()

      const [found] = await conn.query(
        'SELECT id, account FROM domains WHERE name = ? FOR UPDATE',
        [apex],
      )
      const held = found[0]?.account
      if (held && held !== this.account) {
        await conn.rollback()
        skipped.push({ zone: apex, message: `the domain belongs to account ${held}` })
        return null
      }
      let domainId = found[0]?.id
      if (domainId === undefined) {
        const [res] = await conn.query(
          'INSERT INTO domains (name, type, account) VALUES (?, ?, ?)',
          [apex, this.domainType, this.account],
        )
        domainId = res.insertId
      } else if (!held) {
        await conn.query('UPDATE domains SET account = ? WHERE id = ?', [
          this.account,
          domainId,
        ])
      }
      await conn.query(
        'DELETE FROM domainmetadata WHERE domain_id = ? AND kind = ? AND content = ?',
        [domainId, CLAIM, claimant],
      )
      await conn.query(
        'INSERT INTO domainmetadata (domain_id, kind, content) VALUES (?, ?, ?)',
        [domainId, CLAIM, claimant],
      )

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

  /** Drop this nameserver's claim on the zones it left out; remove the unclaimed. */
  async _releaseUnpublished(pool, published, claimant) {
    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()
      const [claimed] = await conn.query(
        `SELECT d.id, d.name FROM domains d
           JOIN domainmetadata m ON m.domain_id = d.id AND m.kind = ? AND m.content = ?
          WHERE d.account = ? FOR UPDATE`,
        [CLAIM, claimant, this.account],
      )
      const released = claimed.filter((d) => !published.has(d.name))
      if (!released.length) {
        await conn.commit()
        return []
      }
      const ids = released.map((d) => d.id)
      await conn.query(
        'DELETE FROM domainmetadata WHERE domain_id IN (?) AND kind = ? AND content = ?',
        [ids, CLAIM, claimant],
      )
      const [still] = await conn.query(
        'SELECT DISTINCT domain_id FROM domainmetadata WHERE domain_id IN (?) AND kind = ?',
        [ids, CLAIM],
      )
      const kept = new Set(still.map((r) => r.domain_id))
      const gone = released.filter((d) => !kept.has(d.id))
      if (gone.length) {
        const goneIds = gone.map((d) => d.id)
        await conn.query('DELETE FROM records WHERE domain_id IN (?)', [goneIds])
        await conn.query('DELETE FROM domainmetadata WHERE domain_id IN (?)', [goneIds])
        await conn.query('DELETE FROM domains WHERE id IN (?)', [goneIds])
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
