'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const MySQLSessionStore = require('../lib/mysql-session-store');

class FakeDatabase {
  constructor() {
    this.sessions = new Map();
  }

  async execute(sql, params) {
    if (sql.startsWith('INSERT INTO user_sessions')) {
      this.sessions.set(params[0], { expires: params[1], data: params[2] });
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('SELECT data FROM user_sessions')) {
      const row = this.sessions.get(params[0]);
      return [[row && row.expires > params[1] ? { data: row.data } : undefined].filter(Boolean)];
    }
    if (sql.startsWith('UPDATE user_sessions')) {
      const row = this.sessions.get(params[1]);
      if (row) row.expires = params[0];
      return [{ affectedRows: row ? 1 : 0 }];
    }
    if (sql.startsWith('DELETE FROM user_sessions WHERE session_id')) {
      const deleted = this.sessions.delete(params[0]);
      return [{ affectedRows: deleted ? 1 : 0 }];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }
}

function callStore(store, method, ...args) {
  return new Promise((resolve, reject) => {
    store[method](...args, (error, value) => error ? reject(error) : resolve(value));
  });
}

test('stores, reads, touches, and removes a serialized session', async () => {
  const store = new MySQLSessionStore(new FakeDatabase(), { cleanupEnabled: false });
  const session = {
    user: { id: 'user-1' },
    cookie: { expires: new Date(Date.now() + 60_000).toISOString() }
  };

  await callStore(store, 'set', 'session-1', session);
  assert.deepEqual(await callStore(store, 'get', 'session-1'), session);
  await callStore(store, 'touch', 'session-1', session);
  await callStore(store, 'destroy', 'session-1');
  assert.equal(await callStore(store, 'get', 'session-1'), null);
  store.close();
});
