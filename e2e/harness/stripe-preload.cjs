'use strict';

const http = require('node:http');
const https = require('node:https');
const moduleBuiltin = require('node:module');

const stubUrlRaw = process.env.E2E_STRIPE_STUB_URL;

if (stubUrlRaw) {
  const stubUrl = new URL(stubUrlRaw);
  const origHttpsRequest = https.request.bind(https);
  const origHttpsGet = https.get.bind(https);
  const origFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;

  function isStripeTarget(input) {
    if (!input) return false;
    if (typeof input === 'string') {
      try {
        return new URL(input).hostname === 'api.stripe.com';
      } catch {
        return false;
      }
    }
    if (input instanceof URL) {
      return input.hostname === 'api.stripe.com';
    }
    if (typeof input === 'object') {
      const host = input.hostname || input.host || '';
      return host === 'api.stripe.com' || String(host).startsWith('api.stripe.com:');
    }
    return false;
  }

  function normalizeArgs(urlOrOptions, maybeOptions, maybeCb) {
    let urlObj = null;
    let options = {};
    let callback = null;

    if (typeof urlOrOptions === 'string' || urlOrOptions instanceof URL) {
      urlObj = new URL(String(urlOrOptions));
      if (typeof maybeOptions === 'function') {
        callback = maybeOptions;
      } else {
        options = maybeOptions || {};
        if (typeof maybeCb === 'function') callback = maybeCb;
      }
    } else {
      options = urlOrOptions || {};
      if (typeof maybeOptions === 'function') {
        callback = maybeOptions;
      }
    }

    return { urlObj, options, callback };
  }

  function forwardToStub(urlObj, options, callback) {
    const rawPath = urlObj
      ? `${urlObj.pathname}${urlObj.search}`
      : options.path || '/';
    const basePath = stubUrl.pathname === '/' ? '' : stubUrl.pathname.replace(/\/$/, '');
    const path = `${basePath}${rawPath.startsWith('/') ? rawPath : `/${rawPath}`}`;

    const headers = { ...(options.headers || {}) };
    headers.host = stubUrl.port ? `${stubUrl.hostname}:${stubUrl.port}` : stubUrl.hostname;

    // Omit TLS-specific properties (agent, ciphers, servername, etc.) when forwarding to local HTTP stub.
    const cleanOptions = {
      protocol: stubUrl.protocol,
      hostname: stubUrl.hostname,
      host: stubUrl.hostname,
      port: stubUrl.port ? Number(stubUrl.port) : stubUrl.protocol === 'https:' ? 443 : 80,
      path,
      method: options.method || 'GET',
      headers,
      timeout: options.timeout,
      signal: options.signal,
    };

    const transport = stubUrl.protocol === 'https:' ? origHttpsRequest : http.request;
    return transport(cleanOptions, callback);
  }

  https.request = function patchedHttpsRequest(urlOrOptions, maybeOptions, maybeCb) {
    const { urlObj, options, callback } = normalizeArgs(urlOrOptions, maybeOptions, maybeCb);
    if (isStripeTarget(urlObj) || isStripeTarget(options)) {
      return forwardToStub(urlObj, options, callback);
    }
    return origHttpsRequest(urlOrOptions, maybeOptions, maybeCb);
  };

  https.get = function patchedHttpsGet(urlOrOptions, maybeOptions, maybeCb) {
    const { urlObj, options, callback } = normalizeArgs(urlOrOptions, maybeOptions, maybeCb);
    if (isStripeTarget(urlObj) || isStripeTarget(options)) {
      const req = forwardToStub(urlObj, { ...options, method: 'GET' }, callback);
      req.end();
      return req;
    }
    return origHttpsGet(urlOrOptions, maybeOptions, maybeCb);
  };

  if (typeof moduleBuiltin.syncBuiltinESMExports === 'function') {
    moduleBuiltin.syncBuiltinESMExports();
  }

  if (origFetch) {
    globalThis.fetch = async function patchedFetch(input, init) {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input?.url;
      if (rawUrl) {
        let parsed = null;
        try {
          parsed = new URL(rawUrl);
        } catch {
          parsed = null;
        }
        if (parsed && parsed.hostname === 'api.stripe.com') {
          const rewritten = `${stubUrl.origin}${parsed.pathname}${parsed.search}`;
          if (typeof input === 'string' || input instanceof URL) {
            return origFetch(rewritten, init);
          }
          const cloned = new Request(rewritten, input);
          return origFetch(cloned, init);
        }
      }
      return origFetch(input, init);
    };
  }
}
