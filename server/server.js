const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const {
  AGENT_ROSTER,
  AGENT_PRESETS,
  resolveExecutionPlan,
  buildControlledSystemPrompt,
  runMahalanobisAudit,
} = require('./agents');
const {
  PROVIDERS,
  listProviderModels,
  runAgentTurn,
} = require('./providers');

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

function buildMcpExecutor(auth) {
  return async (name, args = {}) => {
    const sid = await ensureMcpSession(auth);
    const mcpHeaders = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (auth) mcpHeaders['Authorization'] = auth;
    if (sid) mcpHeaders['Mcp-Session-Id'] = sid;

    const mcpRes = await fetch(MCP_URL, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now() + Math.floor(Math.random() * 1000),
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    });
    return parseMcpResponse(await mcpRes.text());
  };
}

function createAppServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);

    if (req.method === 'GET' && url.pathname === '/api/agents') {
      return sendJson(res, 200, {
        agents: AGENT_ROSTER,
        presets: AGENT_PRESETS,
        providers: Object.values(PROVIDERS).map(({ id, label, defaultModel, keyPlaceholder, helpUrl, helpLabel, fallbackModels }) => ({
          id,
          label,
          defaultModel,
          keyPlaceholder,
          helpUrl,
          helpLabel,
          fallbackModels,
        })),
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/agents/plan') {
      try {
        const { selectedAgents, sandboxMode = false } = JSON.parse(await readBody(req) || '{}');
        const plan = resolveExecutionPlan(selectedAgents, { sandboxMode });
        const qa = plan.qaEnabled ? runMahalanobisAudit({ plan }) : null;
        return sendJson(res, 200, { plan, qa });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    if (req.method === 'GET' && url.pathname === '/api/models') {
      const provider = url.searchParams.get('provider') || 'google';
      const apiKey = url.searchParams.get('key') || '';
      try {
        const data = await listProviderModels(provider, apiKey);
        return sendJson(res, 200, data);
      } catch (err) {
        return sendJson(res, err.status || 502, { error: err.message });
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
      saveOAuthSession();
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
        const {
          provider = 'google',
          apiKey = '',
          model,
          messages = [],
          tools = [],
          selectedAgents,
          sandboxMode = false,
        } = JSON.parse(await readBody(req));

        const plan = resolveExecutionPlan(selectedAgents, { sandboxMode });
        if (plan.selectedAgents.length === 0) {
          return sendJson(res, 400, { error: 'Select at least one mathematician agent checkbox.' });
        }

        const auth = req.headers['authorization'] || (oauthAccessToken ? `Bearer ${oauthAccessToken}` : '');
        const effectiveTools = plan.selectedAgents.includes('shakuntala') || plan.selectedAgents.includes('bhaskara')
          ? tools
          : [];

        const result = await runAgentTurn({
          provider,
          apiKey,
          model,
          systemPrompt: buildControlledSystemPrompt(plan),
          messages,
          tools: effectiveTools,
          executeMcpTool: buildMcpExecutor(auth),
          mode: 'chat',
          plan,
        });

        const qa = plan.qaEnabled
          ? runMahalanobisAudit({ plan, reply: result.reply, toolCalls: result.toolCalls })
          : null;

        return sendJson(res, 200, {
          reply: result.reply,
          toolCalls: result.toolCalls,
          provider: result.provider,
          model: result.model,
          plan,
          qa,
        });
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message });
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/dashboard') {
      try {
        const {
          provider = 'google',
          apiKey = '',
          model,
          tools = [],
          selectedAgents,
          sandboxMode = false,
        } = JSON.parse(await readBody(req));

        const plan = resolveExecutionPlan(selectedAgents, { sandboxMode });
        const auth = req.headers['authorization'] || (oauthAccessToken ? `Bearer ${oauthAccessToken}` : '');
        const prompt = 'Fetch my equity holdings, mutual fund holdings, and available cash/margins using the Kite tools. Sum BOTH equity AND mutual fund current values for totalValue, and sum BOTH equity AND mutual fund P&L for totalPnl. Return ONLY valid JSON (no markdown fences) with this exact shape: {"totalValue": number, "totalPnl": number, "mfValue": number, "cash": number|null, "riskScore": number, "riskLabel": string, "bars": [{"label": string, "pct": number}], "opportunities": [{"title": string, "action": string, "impact": string}], "holdings": [{"name": string, "sub": string, "value": number, "pnl": number}]}. Include 3-4 concrete profit/risk opportunities (e.g. GTT targets, tax-loss harvesting, MF rebalancing), top 10 holdings (both MF and equity) by value, and 3-5 allocation/risk bars.';

        const result = await runAgentTurn({
          provider,
          apiKey,
          model,
          systemPrompt: buildControlledSystemPrompt(plan),
          messages: [{ role: 'user', text: prompt }],
          tools,
          executeMcpTool: buildMcpExecutor(auth),
          mode: 'dashboard',
          plan,
        });

        const match = result.reply.match(/\{[\s\S]*\}/);
        if (!match) return sendJson(res, 500, { error: 'Invalid JSON from model' });
        const parsed = JSON.parse(match[0]);
        if (plan.qaEnabled) {
          parsed.qa = runMahalanobisAudit({ plan, toolCalls: result.toolCalls, data: parsed });
        }
        return sendJson(res, 200, parsed);
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message });
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/market') {
      try {
        const {
          symbol,
          provider = 'google',
          apiKey = '',
          model,
          tools = [],
          selectedAgents,
          sandboxMode = false,
        } = JSON.parse(await readBody(req));

        if (!symbol) return sendJson(res, 400, { error: 'symbol is required' });
        const plan = resolveExecutionPlan(selectedAgents, { sandboxMode });
        const auth = req.headers['authorization'] || (oauthAccessToken ? `Bearer ${oauthAccessToken}` : '');

        const result = await runAgentTurn({
          provider,
          apiKey,
          model,
          systemPrompt: buildControlledSystemPrompt(plan),
          messages: [{
            role: 'user',
            text: `Use the Kite market tool to research "${symbol}". Return ONLY valid JSON (no markdown): {"symbol": string, "price": number, "changePct": number, "trend": string, "support": number, "resistance": number, "prediction": string, "series": [number, ...]} where series has 8-12 recent or simulated-from-OHLC price points for a sparkline graph.`,
          }],
          tools,
          executeMcpTool: buildMcpExecutor(auth),
          mode: 'market',
          symbol,
          plan,
        });

        const match = result.reply.match(/\{[\s\S]*\}/);
        if (!match) return sendJson(res, 500, { error: 'Invalid JSON from model' });
        const parsed = JSON.parse(match[0]);
        if (plan.qaEnabled) {
          parsed.qa = runMahalanobisAudit({ plan, toolCalls: result.toolCalls, data: parsed });
        }
        return sendJson(res, 200, parsed);
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message });
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/cud') {
      try {
        const {
          toolName,
          arguments: args = {},
          selectedAgents,
          sandboxMode = false,
        } = JSON.parse(await readBody(req));

        if (!['gtt', 'alerts', 'orders'].includes(toolName)) {
          return sendJson(res, 400, { error: 'toolName must be gtt, alerts, or orders' });
        }

        const plan = resolveExecutionPlan(selectedAgents, { sandboxMode });
        if (!plan.executionAllowed) {
          return sendJson(res, 200, {
            dryRun: true,
            blockedReason: sandboxMode
              ? 'Local Sandbox Mode is active — order simulated locally.'
              : 'Brahmagupta (Risk Gatekeeper) is unchecked — live execution is locked.',
            simulatedRequest: { toolName, arguments: args },
            plan,
          });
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
}

if (require.main === module) {
  const server = createAppServer();
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Kite MCP PWA running at http://127.0.0.1:${PORT}`);
  });
}

module.exports = { createAppServer, PORT };
