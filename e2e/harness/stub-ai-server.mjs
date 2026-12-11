import http from 'node:http';

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function extractNumbersFromText(text) {
  const results = [];
  // Explicit test override marker: [E2E_AMOUNTS:125.50,274.50]
  const markerMatch = text.match(/\[E2E_AMOUNTS:([^\]]+)\]/i);
  if (markerMatch) {
    for (const part of markerMatch[1].split(',')) {
      const n = Number(part.trim());
      if (Number.isFinite(n) && n > 0) results.push(n);
    }
    if (results.length > 0) return results;
  }

  // Match currency amounts like $1,500.50, ₦250,000.25, USD 400, NGN 500.00
  const regex = /(?:[$₦]|USD\s*|NGN\s*)([0-9][0-9,]*(?:\.[0-9]+)?)/gi;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const cleaned = match[1].replace(/,/g, '');
    const num = Number(cleaned);
    if (Number.isFinite(num) && num > 0) {
      results.push(num);
    }
  }
  return results;
}

function detectCurrency(text) {
  const markerMatch = text.match(/\[E2E_CURRENCY:(USD|NGN)\]/i);
  if (markerMatch) {
    return markerMatch[1].toUpperCase();
  }
  const explicitMatch = text.match(
    /(?:preferred\s*currency|preferredCurrency|target\s*currency|targetCurrency|currency)\s*[:=]\s*["']?(USD|NGN)\b/i,
  );
  if (explicitMatch) {
    return explicitMatch[1].toUpperCase();
  }
  if (/₦|\bNGN\b|\bnaira\b|\bkobo\b/i.test(text)) {
    return 'NGN';
  }
  return 'USD';
}

function buildBriefJson(promptText, systemText) {
  const milestoneOverride = promptText.match(/\[E2E_MILESTONES_JSON:(\{[\s\S]*?\})\]/);
  if (milestoneOverride) {
    return JSON.parse(milestoneOverride[1]);
  }

  const currency = detectCurrency(promptText);
  const extracted = extractNumbersFromText(promptText);
  const amounts = extracted.length > 0 ? extracted : currency === 'NGN' ? [250000, 350000] : [1500, 2500];

  const useAmountField = /\b"amount"\b/.test(systemText) && !/\b"amountMajor"\b/.test(systemText);
  const useDescriptionField = /\b"description"\b/.test(systemText) && !/\b"deliverableSummary"\b/.test(systemText);

  const milestones = amounts.map((amt, index) => {
    const item = {
      sequenceOrder: index + 1,
      title: `Milestone ${index + 1}: ${index === 0 ? 'Initial Delivery' : index === amounts.length - 1 ? 'Final Handoff' : `Phase ${index + 1}`}`,
      deliverableSummary: `Deliverable package for phase ${index + 1} matching client brief scope.`,
      amountMajor: amt,
      dueDays: (index + 1) * 7,
    };
    if (useAmountField) item.amount = amt;
    if (useDescriptionField) item.description = item.deliverableSummary;
    return item;
  });

  const emailMatch = promptText.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const clientNameMatch = promptText.match(/client(?:\s+name)?:\s*([^\n,;]+)/i);

  return {
    title: promptText.slice(0, 60).replace(/\s+/g, ' ').trim() || 'Client Scope Deal',
    clientName: clientNameMatch ? clientNameMatch[1].trim() : 'Acme Client',
    clientEmail: emailMatch ? emailMatch[0] : null,
    currency,
    milestones,
  };
}

function buildRecoveryJson(promptText) {
  const declineMatch = promptText.match(/decline(?:Code|_code)?[:=\s]+([a-z0-9_]+)/i);
  const reasonMatch = promptText.match(/(?:failureReason|reason|message)[:=\s]+([^\n]+)/i);
  const declineDetail = declineMatch ? declineMatch[1] : 'card_declined';
  const reasonDetail = reasonMatch ? reasonMatch[1].trim() : 'Your card was declined.';

  return {
    subject: `Action required: Retry payment for your ScopePay milestone (${declineDetail})`,
    body: `Hi there,\n\nWe noticed your recent milestone payment attempt did not go through (${reasonDetail}). Please use your updated Stripe Checkout retry link to complete the milestone safely.\n\nThank you!`,
    suggestedAction: `Send simulated follow-up and provide fresh Checkout retry link (${declineDetail}).`,
  };
}

export async function startStubAiServer() {
  const requests = [];
  let mode = {
    statusCode: 200,
    malformed: false,
    delayMs: 0,
    timeoutStatus: 504,
  };

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'POST' && (reqUrl.pathname === '/v1/chat/completions' || reqUrl.pathname === '/chat/completions')) {
      let body = {};
      try {
        body = await readJsonBody(req);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Invalid JSON body' } }));
        return;
      }

      const authHeader = req.headers.authorization || '';
      requests.push({
        method: req.method,
        path: reqUrl.pathname,
        authorization: authHeader,
        headers: { ...req.headers },
        body,
        timestamp: Date.now(),
      });

      const messages = Array.isArray(body.messages) ? body.messages : [];
      const systemText = messages
        .filter((m) => m.role === 'system')
        .map((m) => String(m.content || ''))
        .join('\n');
      const userText = messages
        .filter((m) => m.role !== 'system')
        .map((m) => String(m.content || ''))
        .join('\n');
      const combinedText = `${systemText}\n${userText}`;

      if (mode.delayMs > 0) {
        await new Promise((r) => setTimeout(r, mode.delayMs));
      }

      if (combinedText.includes('[E2E_AI_TIMEOUT]')) {
        await new Promise((r) => setTimeout(r, mode.delayMs > 0 ? mode.delayMs : 150));
        res.writeHead(mode.timeoutStatus || 504, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Stub AI simulated upstream timeout', type: 'timeout_error' } }));
        return;
      }

      if (combinedText.includes('[E2E_AI_ERROR]') || mode.statusCode >= 400) {
        const status = mode.statusCode >= 400 ? mode.statusCode : 500;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Stub AI simulated upstream error', type: 'server_error' } }));
        return;
      }

      if (combinedText.includes('[E2E_AI_MALFORMED]') || mode.malformed) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-e2e-malformed',
            object: 'chat.completion',
            model: body.model || 'gpt-4o-mini',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: '{not-valid-json-from-ai' },
                finish_reason: 'stop',
              },
            ],
          }),
        );
        return;
      }

      const isRecovery =
        /\b(payment_failed|last_payment_error|failureReason|declineCode|recovery\s+draft|suggestedAction|failed\s+payment|insufficient_funds|draftSubject)\b/i.test(
          combinedText,
        );

      const contentObj = isRecovery ? buildRecoveryJson(userText) : buildBriefJson(userText, systemText);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: `chatcmpl-e2e-${requests.length}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: body.model || 'gpt-4o-mini',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: JSON.stringify(contentObj),
              },
              finish_reason: 'stop',
            },
          ],
        }),
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `Unhandled stub AI route: ${req.method} ${reqUrl.pathname}` } }));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}/v1`;

  return {
    port: addr.port,
    origin: `http://127.0.0.1:${addr.port}`,
    baseUrl,
    requests,
    setMode(next = {}) {
      mode = { ...mode, ...next };
    },
    reset() {
      requests.length = 0;
      mode = { statusCode: 200, malformed: false, delayMs: 0, timeoutStatus: 504 };
    },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
