import assert from 'node:assert/strict'
import fs from 'node:fs'
import { describe, it } from 'node:test'

import mysql from 'mysql2/promise'

import {
  SOCKET_PATHS,
  localSocket,
  trustedSocket,
  viaLocalSocket,
} from '../lib/mysql-socket.js'

const unix = { skip: process.platform === 'win32' && 'no unix sockets' }
const local = { host: '127.0.0.1', port: 3306, user: 'nt' }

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

describe('trustedSocket', unix, () => {
  const stat = (t, { isSocket = true, uid, dirMode }) => {
    t.mock.method(fs, 'lstatSync', () => ({ isSocket: () => isSocket, uid }))
    t.mock.method(fs, 'statSync', () => ({ mode: dirMode }))
  }
  const stranger = process.getuid() + 1

  it("refuses a stranger's socket in a world-writable directory", (t) => {
    stat(t, { uid: stranger, dirMode: 0o41777 })
    assert.equal(trustedSocket('/tmp/mysql.sock'), false)
  })

  it('trusts a socket of root or of this user, or in a closed directory', (t) => {
    stat(t, { uid: process.getuid(), dirMode: 0o41777 })
    assert.equal(trustedSocket('/tmp/mysql.sock'), true)
    t.mock.restoreAll()
    stat(t, { uid: 0, dirMode: 0o41777 })
    assert.equal(trustedSocket('/tmp/mysql.sock'), true)
    t.mock.restoreAll()
    stat(t, { uid: stranger, dirMode: 0o40755 })
    assert.equal(trustedSocket('/run/mysqld/mysqld.sock'), true)
  })

  it('refuses what is not a socket, such as a symlink to one', (t) => {
    stat(t, { isSocket: false, uid: process.getuid(), dirMode: 0o40755 })
    assert.equal(trustedSocket('/tmp/mysql.sock'), false)
  })
})

describe('viaLocalSocket', unix, () => {
  const serve = (t, { port = 3306, login = true } = {}) => {
    const opened = []
    t.mock.method(fs, 'lstatSync', (file) => ({
      isSocket: () => file === SOCKET_PATHS[0],
      uid: 0,
    }))
    t.mock.method(mysql, 'createConnection', async (cfg) => {
      opened.push(cfg)
      if (!login) throw new Error('Access denied')
      return {
        query: async () => {
          if (port instanceof Error) throw port
          return [[{ port }]]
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
    const cfg = await viaLocalSocket(local)
    assert.equal(cfg.socketPath, SOCKET_PATHS[0])
    assert.equal(opened[0].enableCleartextPlugin, undefined)
    for (const plugin of ['auth_socket', 'unix_socket']) {
      assert.throws(() => cfg.authPlugins[plugin]()(), /peer authentication/)
      assert.throws(() => opened[0].authPlugins[plugin]()(), /peer authentication/)
    }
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
