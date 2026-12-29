# Changelog

The format is based on [Keep a Changelog](https://keepachangelog.com/).

### Unreleased

- fix(mysql): store ssl reaches the connection; DSN errors omit the password #41
- fix(native): an alias answers with its CNAME and the in-zone target #39
- fix(native): a missing name is NXDOMAIN; negative answers carry the SOA #39
- fix(native): refuse names outside its zones; refer delegated subzones #39
- fix(native): signed zones prove negative answers with NSEC #39
- fix(notify): a reply with an over-long TSIG MAC no longer crashes #39
- fix(powerdns-db): remove zones NicTool no longer publishes to it #40
- fix(coredns-redis): remove zones NicTool no longer publishes to it #40
- fix(nt-powerdns): answer SOA, NS and AXFR only for this nameserver's zones #40
- fix(nt-powerdns): SOA has the lowest-id nameserver and the zone minimum #40
- fix(nt-powerdns): AXFR names owners correctly and carries the SOA and NS #40
- fix(nt-powerdns): leave wildcard expansion to PowerDNS #40
- fix(dnssec): generate a missing KSK or ZSK when the other exists #40

### [0.12.1] - 2026-12-25

- fix(mysql): serverPublicKey lets logins work after a MySQL restart #36

### [0.12.0] - 2026-12-20

- source: a zone's assigned nameservers are its apex NS set and SOA MNAME
- FileSource serves a nameserver only its assigned zones
- fix(powerdns-pipe): answer queries in any case
- deps(all): bump to latest

### [0.11.0] - 2026-10-13

- deps(all): bump to latest
- fix: resolve a test hang #29
- doc(README): remove stale TODO section #28

### [0.10.1] - 2026-08-01

- fix(file): watcher windows compatibility

### [0.10.0] - 2026-07-30

- feat(signer/memory): MemorySigner completed. The native engine signs the live zone map in process — NativeNS returns them when the query carries the DO bit.
- feat(dnssec-keys): loads BIND-format keysets into node KeyObjects, so a zone moves between the in-process signer and the file signer without re-keying. Elliptic curves only.
- feat(dnssec-sign): RFC 4034 signing core.
- change(dnssec): native moves from strategy `none` to `memory`.
- feat(backend): answers queries live from NicTool API
- feat(backend/powerdns-pipe): Installs as `nt-powerdns`.

### [0.9.0] - 2026-07-27

- feat(publisher/maradns): added
- feat(publisher/powerdns-db): added
- feat(publisher/tinydns-cdb): completed
- change(source/file): TomlSource -> FileSource, with formats JSON or TOML.
- feat(source/mysql): completed
- feat(config): generates named.conf, nsd.conf, knot.conf, mararc
- feat(native): JS native DNS server (dns2)
- change(rfc1035): use dns-zone.toBind() as exporter
- deps(all): bump to latest

### [0.8.0] - 2026-07-26

- replace native resolver with dns2
- add stub classes server expects: publisher, signer, source, transport

### [0.7.5] - 2026-04-20

- ci: separate coverage runner, trigger on push to main
- ci: remove codeql config, use default

### [0.7.4] - 2026-03-28

- dep(mocha): changed test runner from mocha to node:test
- deps(all): bump to latest
  - dep(eslint): updated to v10
- style: added prettier config

### [0.7.3] - 2024-11-04

- chore: doc/pkg updates (#18)
- chore(deps): bump command-line-usage from 6.1.3 to 7.0.1 (#15)
- ci: use shared test config (#16)

### [0.7.2] - 2022-05-29

- doc(README): add CI badges
- chore(ci): updated shared GHA workflow URLs

### [0.7.1] - 2022-05-29

- chore: publish npm package in @nictool namespace

### 0.7.0 - 2022-04-20

- feat: added index.isDelegated, and tests
- feat: add bin/cleanup
- feat: make index.fullPath windows compatible
- feat(nt-ns): added getTinyZones
- doc(README): add example ./bin/nt-ns.js
- chore(ci): replace .release with submodule
- chore(ci): depend on shared GHA workflows

### 0.6.0 - 2022-04-20

- import and validate zones from NS config ([72f0e2b](https://github.com/NicTool/dns-nameserver/commit/72f0e2b7f4d58a80edd6edad61cd5646e8bf80cb))
- use -v to also show all the RRs
- feat(tinydns): added getZone (extract RRs for a zone from data)
- feat(tinydns): also include . as SOA record

### 0.5.0 - 2022-04-15

- add getZones to bind, knot, mara, nsd, tiny ([4a125c8](https://github.com/NicTool/dns-nameserver/commit/4a125c89ffdaef2800a61dd31bd6de07d450f81a))
- cleanup: remove nearley parsers

### 0.4.0 - 2022-04-10

- convert from CJS to ESM ([11b66b2](https://github.com/NicTool/dns-nameserver/commit/11b66b2b83416fdb3338f9d537c9643814a13960))
- reimplement parsers in pure JS (bye nearley & moo)
- nsd: add value cleanups
- knot: handle array-type items
- test(bind): greatly improved test
- feat: start on nt-ns.js
- switch test coverage report nyc -> c8

### 0.3.0 - 2022-04-09

- add maradns config parser ([1b4608e](https://github.com/NicTool/dns-nameserver/commit/1b4608e22b60250a67823851772538418e59d187))
- split ns implementations into separate files
- fix(nsd): strip double quotes off values
- docs(nsd): tidy up and add comments

### 0.2.0 - 2022-04-08

- knot: add additional fixed sections ([b6acaa3](https://github.com/NicTool/dns-nameserver/commit/b6acaa301de2247059ec13dc0c2701aa36a101a0))
- knot: add URL to config file reference
- nsd: add parser ([fa49d1d](https://github.com/NicTool/dns-nameserver/commit/fa49d1da91e3e3bb2ac40d03bdfe60ea71b03710))

### 0.1.1 - 2022-04-07

- add knot config parser
- named.conf parser, basics

### 0.1.0 - 2022-04-02

- added CHANGELOG

[0.7.1]: https://github.com/NicTool/dns-nameserver/releases/tag/0.7.1
[0.7.2]: https://github.com/NicTool/dns-nameserver/releases/tag/0.7.2
[0.7.3]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.7.3
[0.1.0]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.1.0
[0.1.1]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.1.1
[0.1.2]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.1.2
[0.2.0]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.2.0
[0.3.0]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.3.0
[0.4.0]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.4.0
[0.5.0]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.5.0
[0.6.0]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.6.0
[0.7.4]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.7.4
[0.7.5]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.7.5
[0.8.0]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.8.0
[0.9.0]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.9.0
[0.10.0]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.10.0
[0.10.1]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.10.1
[0.11.0]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.11.0
[0.12.0]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.12.0
[0.12.1]: https://github.com/NicTool/dns-nameserver/releases/tag/v0.12.1
