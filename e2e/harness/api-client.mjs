export class ApiClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.cookies = new Map();
  }

  setCookie(name, value) {
    if (value === '' || value === undefined || value === null) {
      this.cookies.delete(name);
    } else {
      this.cookies.set(name, value);
    }
  }

  getCookie(name) {
    return this.cookies.get(name);
  }

  clearCookies() {
    this.cookies.clear();
  }

  getCookieHeader() {
    if (this.cookies.size === 0) return '';
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  _ingestSetCookies(headers) {
    const setCookies =
      typeof headers.getSetCookie === 'function'
        ? headers.getSetCookie()
        : headers.get('set-cookie')
          ? [headers.get('set-cookie')]
          : [];

    for (const rawCookie of setCookies) {
      if (!rawCookie) continue;
      const [nameVal] = rawCookie.split(';');
      const eqIdx = nameVal.indexOf('=');
      if (eqIdx === -1) continue;
      const name = nameVal.slice(0, eqIdx).trim();
      const val = nameVal.slice(eqIdx + 1).trim();
      const lower = rawCookie.toLowerCase();
      if (val === '' || /max-age=0\b/.test(lower) || /expires=thu, 01 jan 1970/i.test(lower)) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
    return setCookies;
  }

  async request(path, { method = 'GET', body, rawBody, headers = {}, redirect = 'manual' } = {}) {
    const url = path.startsWith('http://') || path.startsWith('https://') ? path : `${this.baseUrl}${path}`;
    const finalHeaders = { ...headers };

    const cookieHeader = this.getCookieHeader();
    if (cookieHeader && !finalHeaders.cookie && !finalHeaders.Cookie) {
      finalHeaders.Cookie = cookieHeader;
    }

    let payloadBody = rawBody;
    if (body !== undefined && rawBody === undefined) {
      payloadBody = JSON.stringify(body);
      if (!finalHeaders['content-type'] && !finalHeaders['Content-Type']) {
        finalHeaders['Content-Type'] = 'application/json';
      }
    }

    const response = await fetch(url, {
      method,
      headers: finalHeaders,
      body: payloadBody,
      redirect,
    });

    const setCookies = this._ingestSetCookies(response.headers);
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }

    return {
      status: response.status,
      ok: response.ok,
      headers: response.headers,
      setCookies,
      text,
      json,
    };
  }

  get(path, opts = {}) {
    return this.request(path, { ...opts, method: 'GET' });
  }

  post(path, body, opts = {}) {
    return this.request(path, { ...opts, method: 'POST', body });
  }

  patch(path, body, opts = {}) {
    return this.request(path, { ...opts, method: 'PATCH', body });
  }

  del(path, opts = {}) {
    return this.request(path, { ...opts, method: 'DELETE' });
  }

  register({ name, email, password }) {
    return this.post('/api/auth/register', { name, email, password });
  }

  login({ email, password }) {
    return this.post('/api/auth/login', { email, password });
  }

  logout() {
    return this.post('/api/auth/logout', {});
  }

  me() {
    return this.get('/api/auth/me');
  }

  createDeal(payload) {
    return this.post('/api/deals', payload);
  }

  listDeals() {
    return this.get('/api/deals');
  }

  getDeal(dealId) {
    return this.get(`/api/deals/${dealId}`);
  }

  patchDeal(dealId, payload) {
    return this.patch(`/api/deals/${dealId}`, payload);
  }

  approveDeal(dealId, payload = { confirmGate: true }) {
    return this.post(`/api/deals/${dealId}/approve`, payload);
  }

  createCheckout(milestoneId, payload = {}) {
    return this.post(`/api/milestones/${milestoneId}/checkout`, payload);
  }

  sendWebhook(rawBody, signature) {
    const headers = { 'Content-Type': 'application/json' };
    if (signature !== undefined && signature !== null) {
      headers['stripe-signature'] = signature;
    }
    return this.request('/api/webhooks/stripe', {
      method: 'POST',
      rawBody,
      headers,
    });
  }
}
