const test = require('node:test');
const assert = require('node:assert/strict');

const BASE_URL = 'http://127.0.0.1:3000';

test('GET / serves index.html', async () => {
  const res = await fetch(`${BASE_URL}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Kite MCP Chat/);
});

test('Static PWA assets are served', async () => {
  for (const path of ['/manifest.json', '/app.js', '/style.css']) {
    const res = await fetch(`${BASE_URL}${path}`);
    assert.equal(res.status, 200, `Expected 200 for ${path}`);
  }
});

test('GET /api/health checks Kite MCP upstream', async () => {
  const res = await fetch(`${BASE_URL}/api/health`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.mcpUrl, 'https://mcp.kite.trade/mcp');
});

test('GET /api/oauth/status returns authenticated boolean', async () => {
  const res = await fetch(`${BASE_URL}/api/oauth/status`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(typeof data.authenticated, 'boolean');
});

test('GET /api/models requires API key', async () => {
  const res = await fetch(`${BASE_URL}/api/models`);
  assert.equal(res.status, 400);
});

test('POST /api/chat requires API key', async () => {
  const res = await fetch(`${BASE_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', text: 'hi' }] }),
  });
  assert.equal(res.status, 400);
});
