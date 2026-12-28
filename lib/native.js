import { createTCPServer, createUDPServer, Packet } from 'dns2'

import Nameserver from './base.js'
import MemoryPublisher from './publisher/memory.js'
import {
  DNSSEC_TYPE_IDS,
  encodable,
  num,
  soaResource,
  toResource,
  wireTypeName,
} from './wire.js'
import { compareOwners } from './dnssec-sign.js'
import { canonical, ownerFqdn } from './zone-name.js'

// ── NativeNS ───────────────────────────────────────────────────────────────────

/**
 * NativeNS – authoritative in-process DNS server.
 *
 * Built on dns2's UDP/TCP servers, which handle framing, EDNS payload-size
 * negotiation and TC-bit truncation. Requires a MemoryPublisher; answers are
 * assembled from the publisher's in-process zone map.
 *
 * Supported qtypes: A, AAAA, CNAME, MX, NS, TXT, SOA, PTR, SRV, CAA.
 * Other types at a name that exists get NODATA. Wildcards are not expanded.
 */
export class NativeNS extends Nameserver {
  constructor(opts = {}) {
    super({ ...opts, type: 'native' })
    if (!(this.publisher instanceof MemoryPublisher)) {
      throw new Error('NativeNS requires a MemoryPublisher')
    }
    this._servers = []
  }

  async start() {
    await super.start()
    for (const l of this.listen) {
      const proto = (l.proto ?? 'udp').toLowerCase()
      const address = l.address ?? '127.0.0.1'
      const port = l.port ?? 53

      if (proto !== 'udp' && proto !== 'tcp') {
        throw new Error(`NativeNS: unsupported proto "${proto}"`)
      }

      const srv = proto === 'udp' ? createUDPServer() : createTCPServer()
      srv.on('request', (request, respond) => {
        try {
          respond(this.answer(request))
        } catch (err) {
          this.emit('error', err)
        }
      })
      // A message dns2 could not decode far enough to answer: no id to echo,
      // so there is nothing to reply to.
      srv.on('requestError', (err) => this.emit('requestError', err))
      srv.on('error', (err) => this.emit('error', err))
      await listen(srv, port, address)
      this._servers.push(srv)
    }
  }

  async stop() {
    await Promise.all(
      this._servers.map(
        (s) =>
          new Promise((resolve) => {
            try {
              s.close(() => resolve())
            } catch {
              resolve()
            }
          }),
      ),
    )
    this._servers = []
    await super.stop()
  }

  boundAddresses() {
    return this._servers.map((s) =>
      typeof s.address === 'function' ? s.address() : null,
    )
  }

  // Returns a Packet rather than a Buffer so the transport can apply its own
  // sizing rules: UDP sets TC and drops sections when the reply will not fit.
  answer(request) {
    if (request.errors.length || !request.questions.length) {
      return Packet.createErrorResponseFromRequest(request, Packet.RCODE.FORMERR, {
        infoCode: Packet.EDE.INVALID_DATA,
        extraText: request.errors.map((e) => e.message).join('; '),
      })
    }

    const [question] = request.questions
    const qtype = question.type
    let name = canonical(question.name)
    let entry = this.publisher.findZone(name)
    if (!entry)
      return Packet.createErrorResponseFromRequest(request, Packet.RCODE.REFUSED)

    const response = Packet.createResponseFromRequest(request)
    response.header.aa = 1
    // RFC 4035 §3.2.1: signatures travel only when the client asks for them.
    const dnssec = dnssecRequested(request)
    const followsAlias = qtype !== Packet.TYPE.CNAME && qtype !== Packet.TYPE.ANY

    // RFC 1034 §4.3.2: an alias is answered with its CNAME, then the lookup
    // restarts at the target while the target is in a zone served here.
    for (let hop = 0; entry && hop <= MAX_CNAME_CHAIN; hop++) {
      const zone = new ZoneView(entry)
      const cut = zone.delegationAbove(name, qtype)
      if (cut) {
        zone.refer(cut, response, dnssec)
        if (!response.answers.length) response.header.aa = 0
        break
      }
      if (zone.answer(name, qtype, response, dnssec)) break
      const alias = followsAlias ? zone.alias(name) : null
      if (!alias) {
        zone.deny(name, response, dnssec)
        break
      }
      zone.add(response.answers, alias, name, dnssec)
      name = canonical(alias.cname)
      entry = this.publisher.findZone(name)
    }

    return response
  }
}

// Long enough for any sane chain, short enough that a loop ends.
const MAX_CNAME_CHAIN = 8

const typeOf = (rec) => String(rec.type ?? '').toUpperCase()

/** One zone's records grouped by owner, for answering a single query. */
class ZoneView {
  constructor({ zone, records }) {
    this.zone = zone
    this.records = records
    this.apex = canonical(zone?.zone ?? '')
    this.byOwner = new Map()
    for (const rec of records) {
      if (rec.deleted) continue
      const owner = ownerFqdn(rec, this.apex)
      if (!this.byOwner.has(owner)) this.byOwner.set(owner, [])
      this.byOwner.get(owner).push(rec)
    }
  }

  at(name) {
    return this.byOwner.get(name) ?? []
  }

  /** A name with records, or an empty non-terminal above some. */
  exists(name) {
    if (name === this.apex || this.byOwner.has(name)) return true
    const suffix = `.${name}`
    for (const owner of this.byOwner.keys()) if (owner.endsWith(suffix)) return true
    return false
  }

  /**
   * The delegation point at or above `name`, below the apex. A DS query at the
   * cut itself belongs to the parent (RFC 4035 §3.1.4.1).
   */
  delegationAbove(name, qtype) {
    for (let at = name; at !== this.apex && at.endsWith(`.${this.apex}`);) {
      const delegated = this.at(at).some((r) => typeOf(r) === 'NS')
      if (delegated && !(at === name && qtype === DNSSEC_TYPE_IDS.DS)) return at
      at = at.slice(at.indexOf('.') + 1)
    }
    return null
  }

  alias(name) {
    return this.at(name).find((r) => typeOf(r) === 'CNAME')
  }

  /** Adds the RRsets at `name` matching `qtype`; true when there were any. */
  answer(name, qtype, response, dnssec) {
    const seen = new Set()
    const types = new Set()
    for (const rec of this.at(name)) {
      const recType = typeOf(rec)
      if (recType === 'SOA') continue // synthesized below
      const wireType = wireTypeName(recType)
      if (qtype !== Packet.TYPE.ANY && Packet.TYPE[wireType] !== qtype) continue
      const resource = toResource(rec, name, this.apex, this.zone)
      if (!resource || !encodable(resource)) continue
      const key = `${wireType}|${JSON.stringify(resource)}`
      if (seen.has(key)) continue
      seen.add(key)
      types.add(Packet.TYPE[wireType] ?? resource.type)
      response.answers.push(resource)
    }

    const wantsSoa =
      qtype === Packet.TYPE.SOA || (qtype === Packet.TYPE.ANY && types.size === 0)
    if (name === this.apex && wantsSoa) {
      const soa = this.soa()
      if (soa) {
        response.answers.push(soa)
        types.add(Packet.TYPE.SOA)
      }
    }

    if (dnssec) this.sign(response.answers, name, types, seen)
    return types.size > 0
  }

  add(section, rec, owner, dnssec) {
    const resource = toResource(rec, owner, this.apex, this.zone)
    if (!resource || !encodable(resource)) return
    section.push(resource)
    if (dnssec) this.sign(section, owner, new Set([resource.type]))
  }

  /** The RRSIGs at `owner` covering `types`. */
  sign(section, owner, types, seen = new Set()) {
    for (const rec of this.at(owner)) {
      if (typeOf(rec) !== 'RRSIG' || !types.has(rec.typeCovered)) continue
      const sig = toResource(rec, owner, this.apex, this.zone)
      if (!sig || !encodable(sig)) continue
      const key = `RRSIG|${JSON.stringify(sig)}`
      if (seen.has(key)) continue
      seen.add(key)
      section.push(sig)
    }
  }

  /**
   * RFC 2308 §3: a negative answer carries the SOA, whose TTL bounds how long
   * it may be cached; §5 takes the lesser of the SOA's TTL and MINIMUM.
   */
  soa({ negative = false } = {}) {
    const soaRec = this.at(this.apex).find((r) => typeOf(r) === 'SOA')
    if (!this.zone && !soaRec) return null
    const ttl = num(soaRec?.ttl ?? this.zone?.ttl, 3600)
    const soa = soaResource(this.apex, ttl, this.zone ?? soaRec, this.apex, this.records)
    if (negative) soa.ttl = Math.min(ttl, soa.minimum)
    return encodable(soa) ? soa : null
  }

  deny(name, response, dnssec) {
    const exists = this.exists(name)
    if (!exists) response.header.rcode = Packet.RCODE.NXDOMAIN
    const soa = this.soa({ negative: true })
    if (!soa) return
    response.authorities.push(soa)
    if (!dnssec) return
    this.sign(response.authorities, this.apex, new Set([Packet.TYPE.SOA]))

    // RFC 4035 §3.1.3: NODATA shows the NSEC at the name (or, for an empty
    // non-terminal, the one covering it); NXDOMAIN shows the NSEC covering the
    // name and the one covering the wildcard at its closest encloser.
    const proofs = exists
      ? [this.nsecAt(name) ?? this.nsecCovering(name)]
      : [this.nsecCovering(name), this.nsecCovering(`*.${this.closestEncloser(name)}`)]
    const added = new Set()
    for (const nsec of proofs) {
      if (!nsec || added.has(nsec)) continue
      added.add(nsec)
      this.add(response.authorities, nsec, ownerFqdn(nsec, this.apex), true)
    }
  }

  closestEncloser(name) {
    let at = name
    while (at !== this.apex && !this.exists(at)) at = at.slice(at.indexOf('.') + 1)
    return at
  }

  nsecAt(name) {
    return this.at(name).find((r) => typeOf(r) === 'NSEC')
  }

  /** The NSEC whose span, in canonical order, contains `name`. */
  nsecCovering(name) {
    for (const rec of this.records) {
      if (rec.deleted || typeOf(rec) !== 'NSEC') continue
      const owner = ownerFqdn(rec, this.apex)
      const next = canonical(rec.next)
      const after = compareOwners(owner, name) < 0
      const wraps = compareOwners(next, owner) <= 0
      if (after && (wraps || compareOwners(name, next) < 0)) return rec
    }
    return null
  }

  /** RFC 1034 §4.3.2 step 3b: NS for the child in authority, glue in additional. */
  refer(cut, response, dnssec) {
    const servers = this.at(cut).filter((r) => typeOf(r) === 'NS')
    for (const rec of servers) this.add(response.authorities, rec, cut, false)
    if (dnssec) {
      const ds = this.at(cut).filter((r) => typeOf(r) === 'DS')
      for (const rec of ds) this.add(response.authorities, rec, cut, true)
      if (!ds.length) {
        const nsec = this.nsecAt(cut)
        if (nsec) this.add(response.authorities, nsec, cut, true)
      }
    }
    for (const rec of servers) {
      const host = canonical(rec.dname)
      if (host !== this.apex && !host.endsWith(`.${this.apex}`)) continue
      for (const glue of this.at(host)) {
        if (typeOf(glue) === 'A' || typeOf(glue) === 'AAAA') {
          this.add(response.additionals, glue, host, false)
        }
      }
    }
  }
}

/**
 * The DO bit — RFC 3225 — is bit 15 of the OPT record's TTL field, which dns2
 * surfaces as a type 41 additional. Without it a validating resolver still
 * works; it just gets no signatures to check.
 */
function dnssecRequested(request) {
  for (const additional of request.additionals ?? []) {
    if (additional.type !== Packet.TYPE.EDNS) continue
    if (additional.do === true || additional.DO === true) return true
    const ttl = Number(additional.ttl ?? 0)
    if (((ttl >>> 15) & 1) === 1) return true
  }
  return false
}

export default NativeNS

// ── Bind helper ───────────────────────────────────────────────────────────────

function listen(server, port, address) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    Promise.resolve(server.listen(port, address)).then(() => {
      server.removeListener('error', reject)
      resolve()
    }, reject)
  })
}
