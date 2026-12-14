'use strict';

const app = require('../server');

module.exports = (req, res) => {
  const requestUrl = new URL(req.url, 'http://vercel.local');
  const apiPath = requestUrl.searchParams.get('__api_path');

  if (apiPath !== null) {
    requestUrl.searchParams.delete('__api_path');
    req.url = `/api/${apiPath}${requestUrl.search}`;
  }

  return app(req, res);
};
