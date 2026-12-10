'use strict';

const session = require('express-session');

function expirySeconds(data, maxAge) {
  const cookie = data.cookie || {};
  const cookieExpiry = cookie.expires || cookie._expires;
  const milliseconds = cookieExpiry ? new Date(cookieExpiry).getTime() : Date.now() + maxAge;
  if (!Number.isFinite(milliseconds)) throw new Error('Invalid session expiry.');
  return Math.floor(milliseconds / 1000);
}

class MySQLSessionStore extends session.Store {
  constructor(db, options = {}) {
    super();
    this.db = db;
    this.maxAge = options.maxAge || 8 * 60 * 60 * 1000;
    this.cleanupTimer = null;
    if (options.cleanupEnabled) {
      this.cleanupTimer = setInterval(() => {
        this.deleteExpired().catch(error => console.error('Session cleanup failed:', error));
      }, options.cleanupInterval || 15 * 60 * 1000);
      this.cleanupTimer.unref();
    }
  }

  get(sessionId, callback) {
    this.db.execute(
      'SELECT data FROM user_sessions WHERE session_id = ? AND expires > ?',
      [sessionId, Math.floor(Date.now() / 1000)]
    ).then(([rows]) => {
      if (!rows.length) return callback(null, null);
      try {
        callback(null, JSON.parse(rows[0].data));
      } catch (error) {
        callback(error);
      }
    }, error => callback(error));
  }

  set(sessionId, data, callback) {
    let expires;
    try {
      expires = expirySeconds(data, this.maxAge);
    } catch (error) {
      callback(error);
      return;
    }
    this.db.execute(
      `INSERT INTO user_sessions (session_id, expires, data) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE expires = VALUES(expires), data = VALUES(data)`,
      [sessionId, expires, JSON.stringify(data)]
    ).then(() => callback(null), error => callback(error));
  }

  touch(sessionId, data, callback) {
    let expires;
    try {
      expires = expirySeconds(data, this.maxAge);
    } catch (error) {
      callback(error);
      return;
    }
    this.db.execute(
      'UPDATE user_sessions SET expires = ? WHERE session_id = ?',
      [expires, sessionId]
    ).then(() => callback(null), error => callback(error));
  }

  destroy(sessionId, callback) {
    this.db.execute('DELETE FROM user_sessions WHERE session_id = ?', [sessionId])
      .then(() => callback(null), error => callback(error));
  }

  deleteExpired() {
    return this.db.execute('DELETE FROM user_sessions WHERE expires <= ?', [Math.floor(Date.now() / 1000)]);
  }

  close() {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }
}

module.exports = MySQLSessionStore;
