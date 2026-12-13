const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const MCP_URL = 'https://mcp.kite.trade/mcp';
const OAUTH_REGISTER_URL = 'https://mcp.kite.trade/register';
const OAUTH_AUTHORIZE_URL = 'https://mcp.kite.trade/authorize';
const OAUTH_TOKEN_URL = 'https://mcp.kite.trade/token';
const REDIRECT_URI = `http://127.0.0.1:${PORT}/oauth/callback`;
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_FILE = path.join(__dirname, '.oauth_session.json');

let oauthClientId = null;
let oauthAccessToken = null;
let mcpSessionId = null;
const pendingStates = new Map();

try {
  if (fs.existsSync(SESSION_FILE)) {
    const saved = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    oauthClientId = saved.oauthClientId || null;
    oauthAccessToken = saved.oauthAccessToken || null;
  }
} catch {}

function saveOAuthSession() {
  try {
    fs.writeFileSync(SESSION_FILE, JSON.stringify({ oauthClientId, oauthAccessToken }), { mode: 0o600 });
  } catch {}
}

async function ensureMcpSession(auth) {
  if (mcpSessionId) return mcpSessionId;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (auth) headers['Authorization'] = auth;

  const initRes = await fetch(MCP_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'Kite MCP Chat', version: '1.0.0' },
      },
    }),
  });
  const sid = initRes.headers.get('mcp-session-id');
  if (sid) {
    mcpSessionId = sid;
    await fetch(MCP_URL, {
      method: 'POST',
      headers: { ...headers, 'Mcp-Session-Id': sid },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    }).catch(() => {});
  }
  return mcpSessionId;
}

function base64Url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.apk': 'application/vnd.android.package-archive',
};

function parseMcpResponse(text) {
  try {
    return JSON.parse(text);
  } catch {
    // Handle SSE format: "event: message\ndata: {...}\n\n"
    const lines = text.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].startsWith('data:')) {
        const payload = lines[i].slice(5).trim();
        if (payload && payload !== '[DONE]') {
          try {
            return JSON.parse(payload);
          } catch {}
        }
      }
    }
    return { raw: text };
  }
}

function sanitizeSchema(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(sanitizeSchema);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'additionalProperties' || k === '$schema') continue;
    out[k] = sanitizeSchema(v);
  }
  return out;
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1e6) reject(new Error('Payload too large'));
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'GET' && url.pathname === '/api/models') {
    const apiKey = url.searchParams.get('key');
    if (!apiKey) return sendJson(res, 400, { error: 'API key required' });
    try {
      const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
      const gData = await gRes.json();
      if (!gRes.ok) return sendJson(res, gRes.status, { error: gData.error?.message || 'Failed to fetch models' });
      const models = (gData.models || [])
        .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map((m) => m.name.replace(/^models\//, ''));
      return sendJson(res, 200, { models });
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/health') {
    try {
      const upstream = await fetch(MCP_URL, { method: 'GET' });
      return sendJson(res, 200, {
        ok: true,
        mcpUrl: MCP_URL,
        upstreamStatus: upstream.status,
        wwwAuthenticate: upstream.headers.get('www-authenticate') || null,
      });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/oauth/status') {
    return sendJson(res, 200, { authenticated: Boolean(oauthAccessToken) });
  }

  if (req.method === 'POST' && url.pathname === '/api/oauth/logout') {
    oauthAccessToken = null;
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/oauth/start') {
    try {
      if (!oauthClientId) {
        const regRes = await fetch(OAUTH_REGISTER_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client_name: 'Kite MCP PWA',
            redirect_uris: [REDIRECT_URI],
            grant_types: ['authorization_code'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
          }),
        });
        const regData = await regRes.json();
        if (!regRes.ok || !regData.client_id) {
          throw new Error(regData.error_description || regData.error || 'Client registration failed');
        }
        oauthClientId = regData.client_id;
      }

      const verifier = base64Url(crypto.randomBytes(32));
      const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
      const state = base64Url(crypto.randomBytes(16));
      pendingStates.set(state, verifier);

      const authUrl = new URL(OAUTH_AUTHORIZE_URL);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('client_id', oauthClientId);
      authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
      authUrl.searchParams.set('code_challenge', challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('scope', 'default');

      res.writeHead(302, { Location: authUrl.toString() });
      return res.end();
    } catch (err) {
      res.writeHead(302, { Location: `/#oauth=error&msg=${encodeURIComponent(err.message)}` });
      return res.end();
    }
  }

  if (req.method === 'GET' && url.pathname === '/oauth/callback') {
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const errParam = url.searchParams.get('error_description') || url.searchParams.get('error');

    if (errParam) {
      res.writeHead(302, { Location: `/#oauth=error&msg=${encodeURIComponent(errParam)}` });
      return res.end();
    }

    const verifier = pendingStates.get(state);
    pendingStates.delete(state);
    if (!code || !verifier) {
      res.writeHead(302, { Location: '/#oauth=error&msg=Invalid+OAuth+state' });
      return res.end();
    }

    try {
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: oauthClientId,
        code_verifier: verifier,
      });
      const tokRes = await fetch(OAUTH_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const tokData = await tokRes.json();
      if (!tokRes.ok || !tokData.access_token) {
        throw new Error(tokData.error_description || tokData.error || 'Token exchange failed');
      }
      oauthAccessToken = tokData.access_token;
      mcpSessionId = null;
      saveOAuthSession();
      res.writeHead(302, { Location: '/#oauth=success' });
      return res.end();
    } catch (err) {
      res.writeHead(302, { Location: `/#oauth=error&msg=${encodeURIComponent(err.message)}` });
      return res.end();
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/chat') {
    try {
      const { apiKey, model = 'gemini-2.5-flash', messages = [], tools = [] } = JSON.parse(await readBody(req));
      if (!apiKey) return sendJson(res, 400, { error: 'Gemini API key is required' });

      const auth = req.headers['authorization'] || (oauthAccessToken ? `Bearer ${oauthAccessToken}` : '');
      const functionDeclarations = tools.map((t) => ({
        name: t.name,
        description: t.description || '',
        parameters: sanitizeSchema(t.inputSchema || { type: 'object', properties: {} }),
      }));

      const contents = messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.text }],
      }));

      const systemInstruction = {
        parts: [{
          text: [
            'You are a concise, visual Kite portfolio & risk-analysis assistant.',
            'Keep text brief—use bullet points and short takeaways instead of long paragraphs.',
            'Always include a brief Risk Analysis (concentration, sector/MF overlap, drawdown) when analyzing portfolios.',
            'To show percentages, allocations, or risk scores visually, output lines in this exact format:',
            '[BAR: Label | 45%]',
            'Example:',
            '[BAR: Mutual Funds | 82%]',
            '[BAR: Direct Equity | 18%]',
            '[BAR: Concentration Risk | 65%]',
          ].join('\n'),
        }],
      };

      const toolCallsLog = [];
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

      for (let step = 0; step < 5; step++) {
        const body = { systemInstruction, contents };
        if (functionDeclarations.length > 0) {
          body.tools = [{ functionDeclarations }];
        }

        const gRes = await fetch(geminiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const gData = await gRes.json();
        if (!gRes.ok) {
          return sendJson(res, gRes.status, { error: gData.error?.message || 'Gemini API error' });
        }

        const candidate = gData.candidates?.[0];
        const parts = candidate?.content?.parts || [];
        const fnCallParts = parts.filter((p) => p.functionCall);

        if (fnCallParts.length === 0) {
          const reply = parts.map((p) => p.text || '').join('\n').trim() || '(No response)';
          return sendJson(res, 200, { reply, toolCalls: toolCallsLog });
        }

        const sid = await ensureMcpSession(auth);
        const mcpHeaders = {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        };
        if (auth) mcpHeaders['Authorization'] = auth;
        if (sid) mcpHeaders['Mcp-Session-Id'] = sid;

        const fnResponses = await Promise.all(
          fnCallParts.map(async (fnCallPart) => {
            const { name, args } = fnCallPart.functionCall;
            toolCallsLog.push({ name, args: args || {} });

            const mcpRes = await fetch(MCP_URL, {
              method: 'POST',
              headers: mcpHeaders,
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: Date.now() + Math.floor(Math.random() * 1000),
                method: 'tools/call',
                params: { name, arguments: args || {} },
              }),
            });
            const mcpResult = parseMcpResponse(await mcpRes.text());
            return { functionResponse: { name, response: { result: mcpResult } } };
          })
        );

        contents.push({ role: 'model', parts: fnCallParts });
        contents.push({ role: 'user', parts: fnResponses });
      }

      return sendJson(res, 200, { reply: 'Reached maximum tool call steps.', toolCalls: toolCallsLog });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/dashboard') {
    try {
      const { apiKey, model = 'gemini-3.5-flash-lite', tools = [] } = JSON.parse(await readBody(req));
      if (!apiKey) return sendJson(res, 400, { error: 'Gemini API key is required' });

      const auth = req.headers['authorization'] || (oauthAccessToken ? `Bearer ${oauthAccessToken}` : '');
      const functionDeclarations = tools.map((t) => ({
        name: t.name,
        description: t.description || '',
        parameters: sanitizeSchema(t.inputSchema || { type: 'object', properties: {} }),
      }));

      const contents = [{
        role: 'user',
        parts: [{
          text: 'Fetch my equity holdings, mutual fund holdings, and available cash/margins using the Kite tools. Sum BOTH equity AND mutual fund current values for totalValue, and sum BOTH equity AND mutual fund P&L for totalPnl. Return ONLY valid JSON (no markdown fences) with this exact shape: {"totalValue": number, "totalPnl": number, "mfValue": number, "cash": number|null, "riskScore": number, "riskLabel": string, "bars": [{"label": string, "pct": number}], "opportunities": [{"title": string, "action": string, "impact": string}], "holdings": [{"name": string, "sub": string, "value": number, "pnl": number}]}. Include 3-4 concrete profit/risk opportunities (e.g. GTT targets, tax-loss harvesting, MF rebalancing), top 10 holdings (both MF and equity) by value, and 3-5 allocation/risk bars.',
        }],
      }];

      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      for (let step = 0; step < 5; step++) {
        const body = { contents };
        if (functionDeclarations.length > 0) body.tools = [{ functionDeclarations }];
        const gRes = await fetch(geminiUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const gData = await gRes.json();
        if (!gRes.ok) return sendJson(res, gRes.status, { error: gData.error?.message || 'Gemini API error' });

        const parts = gData.candidates?.[0]?.content?.parts || [];
        const fnCallParts = parts.filter((p) => p.functionCall);
        if (fnCallParts.length === 0) {
          const rawText = parts.map((p) => p.text || '').join('\n').trim();
          const match = rawText.match(/\{[\s\S]*\}/);
          if (!match) return sendJson(res, 500, { error: 'Invalid JSON from model' });
          return sendJson(res, 200, JSON.parse(match[0]));
        }

        const sid = await ensureMcpSession(auth);
        const mcpHeaders = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
        if (auth) mcpHeaders['Authorization'] = auth;
        if (sid) mcpHeaders['Mcp-Session-Id'] = sid;

        const fnResponses = await Promise.all(
          fnCallParts.map(async (fnCallPart) => {
            const { name, args } = fnCallPart.functionCall;
            const mcpRes = await fetch(MCP_URL, {
              method: 'POST',
              headers: mcpHeaders,
              body: JSON.stringify({ jsonrpc: '2.0', id: Date.now() + Math.floor(Math.random() * 1000), method: 'tools/call', params: { name, arguments: args || {} } }),
            });
            return { functionResponse: { name, response: { result: parseMcpResponse(await mcpRes.text()) } } };
          })
        );
        contents.push({ role: 'model', parts: fnCallParts });
        contents.push({ role: 'user', parts: fnResponses });
      }
      return sendJson(res, 500, { error: 'Dashboard timed out' });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/market') {
    try {
      const { symbol, apiKey, model = 'gemini-3.5-flash-lite', tools = [] } = JSON.parse(await readBody(req));
      if (!apiKey || !symbol) return sendJson(res, 400, { error: 'symbol and apiKey are required' });

      const auth = req.headers['authorization'] || (oauthAccessToken ? `Bearer ${oauthAccessToken}` : '');
      const functionDeclarations = tools.map((t) => ({
        name: t.name,
        description: t.description || '',
        parameters: sanitizeSchema(t.inputSchema || { type: 'object', properties: {} }),
      }));

      const contents = [{
        role: 'user',
        parts: [{
          text: `Use the Kite market tool to research "${symbol}". Return ONLY valid JSON (no markdown): {"symbol": string, "price": number, "changePct": number, "trend": string, "support": number, "resistance": number, "prediction": string, "series": [number, ...]} where series has 8-12 recent or simulated-from-OHLC price points for a sparkline graph.`,
        }],
      }];

      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      for (let step = 0; step < 5; step++) {
        const body = { contents };
        if (functionDeclarations.length > 0) body.tools = [{ functionDeclarations }];
        const gRes = await fetch(geminiUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const gData = await gRes.json();
        if (!gRes.ok) return sendJson(res, gRes.status, { error: gData.error?.message || 'Gemini API error' });

        const parts = gData.candidates?.[0]?.content?.parts || [];
        const fnCallParts = parts.filter((p) => p.functionCall);
        if (fnCallParts.length === 0) {
          const rawText = parts.map((p) => p.text || '').join('\n').trim();
          const match = rawText.match(/\{[\s\S]*\}/);
          if (!match) return sendJson(res, 500, { error: 'Invalid JSON from model' });
          return sendJson(res, 200, JSON.parse(match[0]));
        }

        const sid = await ensureMcpSession(auth);
        const mcpHeaders = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
        if (auth) mcpHeaders['Authorization'] = auth;
        if (sid) mcpHeaders['Mcp-Session-Id'] = sid;

        const fnResponses = await Promise.all(
          fnCallParts.map(async (fnCallPart) => {
            const { name, args } = fnCallPart.functionCall;
            const mcpRes = await fetch(MCP_URL, {
              method: 'POST',
              headers: mcpHeaders,
              body: JSON.stringify({ jsonrpc: '2.0', id: Date.now() + Math.floor(Math.random() * 1000), method: 'tools/call', params: { name, arguments: args || {} } }),
            });
            return { functionResponse: { name, response: { result: parseMcpResponse(await mcpRes.text()) } } };
          })
        );
        contents.push({ role: 'model', parts: fnCallParts });
        contents.push({ role: 'user', parts: fnResponses });
      }
      return sendJson(res, 500, { error: 'Market analysis timed out' });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/cud') {
    try {
      const { toolName, arguments: args = {} } = JSON.parse(await readBody(req));
      if (!['gtt', 'alerts', 'orders'].includes(toolName)) {
        return sendJson(res, 400, { error: 'toolName must be gtt, alerts, or orders' });
      }
      const auth = req.headers['authorization'] || (oauthAccessToken ? `Bearer ${oauthAccessToken}` : '');
      const sid = await ensureMcpSession(auth);
      const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
      if (auth) headers['Authorization'] = auth;
      if (sid) headers['Mcp-Session-Id'] = sid;

      const mcpRes = await fetch(MCP_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name: toolName, arguments: args } }),
      });
      return sendJson(res, mcpRes.status, parseMcpResponse(await mcpRes.text()));
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/mcp') {
    try {
      const raw = await readBody(req);
      const auth = req.headers['authorization'] || (oauthAccessToken ? `Bearer ${oauthAccessToken}` : '');
      const sid = await ensureMcpSession(auth);
      const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      };
      if (auth) headers['Authorization'] = auth;
      if (sid) headers['Mcp-Session-Id'] = sid;

      const upstream = await fetch(MCP_URL, {
        method: 'POST',
        headers,
        body: raw,
      });

      const text = await upstream.text();
      const parsed = parseMcpResponse(text);
      return sendJson(res, upstream.status, parsed);
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  // Static file serving
  let filePath = url.pathname === '/' ? '/index.html' : url.pathname;
  const safePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    const ext = path.extname(fullPath);
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Kite MCP PWA running at http://127.0.0.1:${PORT}`);
});
