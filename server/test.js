const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createAppServer } = require('./server');
const { resolveExecutionPlan, runMahalanobisAudit } = require('./agents');

let server;
let BASE_URL;

before(async () => {
  server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  BASE_URL = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('GET / serves index.html with clear login & multi-provider UI', async () => {
  const res = await fetch(`${BASE_URL}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Kite MCP Chat/);
  assert.match(html, /Google/);
  assert.match(html, /ChatGPT/);
  assert.match(html, /Claude/);
  assert.match(html, /agent-checkbox-list/);
});

test('Static PWA assets are served', async () => {
  for (const p of ['/manifest.json', '/app.js', '/style.css']) {
    const res = await fetch(`${BASE_URL}${p}`);
    assert.equal(res.status, 200, `Expected 200 for ${p}`);
  }
});

test('GET /api/agents returns 6 Indian mathematician agents and 4 providers', async () => {
  const res = await fetch(`${BASE_URL}/api/agents`);
  assert.equal(res.status, 200);
  const data = await res.json();
  const ids = data.agents.map((a) => a.id);
  assert.deepEqual(ids, ['aryabhata', 'shakuntala', 'bhaskara', 'ramanujan', 'brahmagupta', 'mahalanobis']);
  const providerIds = data.providers.map((p) => p.id);
  assert.deepEqual(providerIds, ['google', 'openai', 'anthropic', 'mock']);
});

test('POST /api/agents/plan enforces Brahmagupta lock and partial-context warnings', async () => {
  const res = await fetch(`${BASE_URL}/api/agents/plan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ selectedAgents: ['ramanujan', 'mahalanobis'], sandboxMode: false }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.plan.executionAllowed, false);
  assert.equal(data.plan.executionMode, 'DRY_RUN_ONLY');
  assert.ok(data.plan.warnings.some((w) => w.includes('PARTIAL_CONTEXT')));
  assert.ok(data.plan.warnings.some((w) => w.includes('Brahmagupta')));
  assert.equal(data.qa.status, 'PASS');
});

test('GET /api/oauth/status returns authenticated boolean', async () => {
  const res = await fetch(`${BASE_URL}/api/oauth/status`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(typeof data.authenticated, 'boolean');
});

test('GET /api/models requires API key for live providers and works for mock', async () => {
  for (const provider of ['google', 'openai', 'anthropic']) {
    const res = await fetch(`${BASE_URL}/api/models?provider=${provider}`);
    assert.equal(res.status, 400, `Expected 400 for ${provider} without key`);
  }
  const mockRes = await fetch(`${BASE_URL}/api/models?provider=mock`);
  assert.equal(mockRes.status, 200);
  const mockData = await mockRes.json();
  assert.deepEqual(mockData.models, ['mahalanobis-sandbox-v1']);
});

test('POST /api/chat validates API key, empty agents, and runs mock sandbox with Mahalanobis QA', async () => {
  const noKeyRes = await fetch(`${BASE_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'openai', messages: [{ role: 'user', text: 'hi' }] }),
  });
  assert.equal(noKeyRes.status, 400);

  const noAgentRes = await fetch(`${BASE_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'mock', selectedAgents: [], messages: [{ role: 'user', text: 'hi' }] }),
  });
  assert.equal(noAgentRes.status, 400);

  const okRes = await fetch(`${BASE_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: 'mock',
      selectedAgents: ['aryabhata', 'shakuntala', 'ramanujan', 'mahalanobis'],
      sandboxMode: true,
      messages: [{ role: 'user', text: 'Check INFY' }],
    }),
  });
  assert.equal(okRes.status, 200);
  const okData = await okRes.json();
  assert.match(okData.reply, /Aryabhata/);
  assert.match(okData.reply, /Shakuntala/);
  assert.equal(okData.qa.status, 'PASS');
});

test('POST /api/dashboard & /api/market return structured JSON in mock sandbox mode', async () => {
  const dashRes = await fetch(`${BASE_URL}/api/dashboard`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'mock', sandboxMode: true }),
  });
  assert.equal(dashRes.status, 200);
  const dash = await dashRes.json();
  assert.equal(typeof dash.totalValue, 'number');
  assert.equal(dash.qa.status, 'PASS');

  const mktRes = await fetch(`${BASE_URL}/api/market`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'mock', symbol: 'INFY', sandboxMode: true }),
  });
  assert.equal(mktRes.status, 200);
  const mkt = await mktRes.json();
  assert.equal(mkt.symbol, 'INFY');
  assert.ok(Array.isArray(mkt.series));
});

test('POST /api/cud blocks live execution when Brahmagupta is unchecked or sandboxMode is true', async () => {
  const res = await fetch(`${BASE_URL}/api/cud`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      toolName: 'orders',
      selectedAgents: ['shakuntala', 'ramanujan'],
      sandboxMode: false,
      arguments: { tradingsymbol: 'INFY', quantity: 1 },
    }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.dryRun, true);
  assert.match(data.blockedReason, /Brahmagupta/);
});

test('Mahalanobis audit catches invalid probability sum and out-of-bounds bars', () => {
  const plan = resolveExecutionPlan(['ramanujan', 'mahalanobis'], { sandboxMode: true });
  const failAudit = runMahalanobisAudit({
    plan,
    reply: '[BAR: Overcap | 140%]',
    data: { scenarios: [{ probability: 0.6 }, { probability: 0.6 }] },
  });
  assert.equal(failAudit.status, 'FAIL');
});
