import http from 'node:http';

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseFormBody(rawBody) {
  const searchParams = new URLSearchParams(rawBody);
  const flat = {};
  const metadata = {};
  const paymentIntentMetadata = {};

  for (const [key, value] of searchParams.entries()) {
    flat[key] = value;
    const metaMatch = key.match(/^metadata\[([^\]]+)\]$/);
    if (metaMatch) {
      metadata[metaMatch[1]] = value;
    }
    const piMetaMatch = key.match(/^payment_intent_data\[metadata\]\[([^\]]+)\]$/);
    if (piMetaMatch) {
      paymentIntentMetadata[piMetaMatch[1]] = value;
    }
  }

  return {
    flat,
    metadata,
    paymentIntentMetadata,
    currency: flat['line_items[0][price_data][currency]'] || flat.currency || 'usd',
    unitAmount: flat['line_items[0][price_data][unit_amount]']
      ? Number(flat['line_items[0][price_data][unit_amount]'])
      : null,
    productName: flat['line_items[0][price_data][product_data][name]'] || null,
    mode: flat.mode || 'payment',
    successUrl: flat.success_url || null,
    cancelUrl: flat.cancel_url || null,
  };
}

export async function startStubStripeServer() {
  const requests = [];
  const sessions = new Map();
  let counter = 0;
  let errorMode = null;

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const addr = server.address();
    const origin = `http://127.0.0.1:${addr.port}`;

    if (req.method === 'POST' && reqUrl.pathname === '/v1/checkout/sessions') {
      const rawBody = await readRawBody(req);
      const parsed = parseFormBody(rawBody);
      const record = {
        method: req.method,
        path: reqUrl.pathname,
        authorization: req.headers.authorization || '',
        idempotencyKey: req.headers['idempotency-key'] || '',
        headers: { ...req.headers },
        rawBody,
        ...parsed,
        timestamp: Date.now(),
      };
      requests.push(record);

      if (errorMode) {
        const status = errorMode.status || 500;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              type: 'api_error',
              code: errorMode.code || 'stub_stripe_error',
              message: errorMode.message || 'Simulated Stripe API failure',
            },
          }),
        );
        return;
      }

      counter += 1;
      const sessionId = `cs_test_e2e_${String(counter).padStart(4, '0')}`;
      const sessionObj = {
        id: sessionId,
        object: 'checkout.session',
        mode: parsed.mode,
        payment_intent: null,
        currency: parsed.currency,
        amount_total: parsed.unitAmount,
        status: 'open',
        payment_status: 'unpaid',
        url: `${origin}/mock-checkout/${sessionId}`,
        success_url: parsed.successUrl,
        cancel_url: parsed.cancelUrl,
        metadata: parsed.metadata,
        payment_intent_data: {
          metadata: parsed.paymentIntentMetadata,
        },
        created: Math.floor(Date.now() / 1000),
      };
      sessions.set(sessionId, sessionObj);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(sessionObj));
      return;
    }

    const sessionGetMatch = reqUrl.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)$/);
    if (req.method === 'GET' && sessionGetMatch) {
      const session = sessions.get(sessionGetMatch[1]);
      if (!session) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'No such checkout.session' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(session));
      return;
    }

    const mockPageMatch = reqUrl.pathname.match(/^\/mock-checkout\/([^/]+)$/);
    if (req.method === 'GET' && mockPageMatch) {
      const session = sessions.get(mockPageMatch[1]);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        `<!doctype html><html><head><title>Stub Stripe Checkout</title></head><body>` +
          `<h1>ScopePay Local Stub Stripe Checkout (Test Mode)</h1>` +
          `<p data-testid="stub-session-id">${mockPageMatch[1]}</p>` +
          `<p data-testid="stub-amount">${session?.amount_total ?? ''}</p>` +
          `<p data-testid="stub-currency">${session?.currency ?? ''}</p>` +
          `</body></html>`,
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { type: 'invalid_request_error', message: `Unhandled route ${req.method} ${reqUrl.pathname}` } }));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();

  return {
    port: addr.port,
    origin: `http://127.0.0.1:${addr.port}`,
    requests,
    sessions,
    setErrorMode(mode) {
      errorMode = mode;
    },
    reset() {
      requests.length = 0;
      sessions.clear();
      errorMode = null;
    },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
