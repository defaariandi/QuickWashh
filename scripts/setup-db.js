'use strict';

const { initializeDatabase, mysqlPool, sessionStore } = require('../server');

async function setup() {
  try {
    await initializeDatabase();
    console.log('Quick Wash MySQL tables are ready.');
  } catch (error) {
    console.error('Could not initialize the MySQL database:', error);
    process.exitCode = 1;
  } finally {
    await sessionStore.close();
    await mysqlPool.end();
  }
}

setup();
