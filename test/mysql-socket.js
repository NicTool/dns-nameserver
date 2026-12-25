import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'

import mysql from 'mysql2/promise'

import {
  SOCKET_PATHS,
  localSocket,
  trustedSocket,
  viaLocalSocket,
} from '../lib/mysql-socket.js'

const unix = { skip: process.platform === 'win32' && 'no unix sockets' }
const local = { host: '127.0.0.1', port: 3306, user: 'nt' }

// The rules skip the socket for root, which runs the tests in a container.
beforeEach(() => {
  mock.method(process, 'getuid', () => 4242)
})
afterEach(() => {
  mock.restoreAll()
})
const passwordAccount =
  "CREATE USER 'nt'@'localhost' IDENTIFIED WITH 'caching_sha2_password' AS '$A$005$x'"

describe('localSocket', unix, () => {
  it('finds a server socket for a loopback host', () => {
    for (const host of ['localhost', '127.0.0.1', '::1']) {
      assert.equal(
        localSocket({ ...local, host }, (file) => file === SOCKET_PATHS[3]),
        SOCKET_PATHS[3],
      )
    }
  })

  it('leaves remote hosts, a chosen socket and TLS alone', () => {
    const exists = () => true
    assert.equal(localSocket({ ...local, host: 'db.example.com' }, exists), undefined)
    assert.equal(localSocket({ ...local, socketPath: '/srv/my.sock' }, exists), undefined)
    assert.equal(localSocket({ ...local, ssl: {} }, exists), undefined)
    assert.equal(
      localSocket(local, () => false),
      undefined,
    )
  })
})

describe('peer authentication', unix, () => {
  const exists = () => true

  it('skips the socket for the MySQL user named like this OS user', () => {
    assert.equal(
      localSocket({ ...local, user: os.userInfo().username }, exists),
      undefined,
    )
    assert.equal(localSocket(local, exists), SOCKET_PATHS[0])
  })

  it('skips the socket when running as root', (t) => {
    t.mock.method(process, 'getuid', () => 0)
    assert.equal(localSocket(local, exists), undefined)
  })
})

describe('trustedSocket', unix, () => {
  const stat = (t, { isSocket = true, uid, dirMode }) => {
    t.mock.method(fs, 'lstatSync', () => ({ isSocket: () => isSocket, uid }))
    t.mock.method(fs, 'statSync', () => ({ mode: dirMode }))
  }
  const stranger = process.getuid() + 1

  it('refuses any socket in a world-writable directory', (t) => {
    for (const uid of [0, process.getuid(), stranger]) {
      stat(t, { uid, dirMode: 0o41777 })
      assert.equal(trustedSocket('/tmp/mysql.sock'), false, `uid ${uid}`)
      t.mock.restoreAll()
    }
  })

  it('trusts a socket in a directory others cannot write to', (t) => {
    stat(t, { uid: stranger, dirMode: 0o40755 })
    assert.equal(trustedSocket('/run/mysqld/mysqld.sock'), true)
  })

  it('refuses what is not a socket, such as a symlink to one', (t) => {
    stat(t, { isSocket: false, uid: process.getuid(), dirMode: 0o40755 })
    assert.equal(trustedSocket('/tmp/mysql.sock'), false)
  })
})

describe('viaLocalSocket', unix, () => {
  const serve = (t, { port = 3306, login = true, account = passwordAccount } = {}) => {
    const opened = []
    t.mock.method(fs, 'lstatSync', (file) => ({
      isSocket: () => file === SOCKET_PATHS[0],
      uid: 0,
    }))
    t.mock.method(fs, 'statSync', () => ({ mode: 0o40755 }))
    t.mock.method(mysql, 'createConnection', async (cfg) => {
      opened.push(cfg)
      if (!login) throw new Error('Access denied')
      return {
        query: async (sql) => {
          if (port instanceof Error) throw port
          if (!/SHOW CREATE USER/.test(sql)) return [[{ port }]]
          if (account instanceof Error) throw account
          return [[{ 'CREATE USER for nt@localhost': account }]]
        },
        end: async () => {
          if (port instanceof Error) throw port
        },
        destroy() {},
      }
    })
    return opened
  }

  it('adds the socket when it serves the configured port', async (t) => {
    const opened = serve(t)
    assert.deepEqual(await viaLocalSocket(local), {
      ...local,
      socketPath: SOCKET_PATHS[0],
    })
    assert.equal(opened[0].enableCleartextPlugin, undefined)
  })

  it('keeps TCP for an account the socket lets in by peer credentials', async (t) => {
    for (const account of [
      "CREATE USER 'nt'@'localhost' IDENTIFIED WITH 'auth_socket'",
      "CREATE USER `nt`@`localhost` IDENTIFIED VIA mysql_native_password USING 'invalid' OR unix_socket",
    ]) {
      serve(t, { account })
      assert.deepEqual(await viaLocalSocket(local), local, account)
      t.mock.restoreAll()
    }
  })

  it("keeps TCP when the account's authentication can't be read", async (t) => {
    serve(t, { account: new Error('denied') })
    assert.deepEqual(await viaLocalSocket(local), local)
  })

  it('keeps TCP when the socket is another server', async (t) => {
    serve(t, { port: 3307 })
    assert.deepEqual(await viaLocalSocket(local), local)
  })

  it("keeps TCP when the socket won't let the user in", async (t) => {
    serve(t, { login: false })
    assert.deepEqual(await viaLocalSocket(local), local)
  })

  it("keeps TCP when the socket's server won't say its port", async (t) => {
    serve(t, { port: new Error('lost connection') })
    assert.deepEqual(await viaLocalSocket(local), local)
  })

  it('leaves a remote host alone', async (t) => {
    const opened = serve(t)
    const remote = { ...local, host: 'db.example.com' }
    assert.deepEqual(await viaLocalSocket(remote), remote)
    assert.equal(opened.length, 0)
  })
})
