if (window.AndroidBridge) {
  const pendingBridge = new Map();
  let bridgeSeq = 1;
  window.__bridgeResolve = (id, b64) => {
    const resolve = pendingBridge.get(id);
    if (!resolve) return;
    pendingBridge.delete(id);
    const jsonStr = decodeURIComponent(escape(atob(b64)));
    resolve(JSON.parse(jsonStr));
  };
  const origFetch = window.fetch.bind(window);
  window.fetch = (url, opts = {}) => {
    if (typeof url === 'string' && url.startsWith('/api/')) {
      return new Promise((resolve) => {
        const id = String(bridgeSeq++);
        pendingBridge.set(id, (res) => {
          resolve({
            ok: res.status >= 200 && res.status < 300,
            status: res.status,
            json: async () => JSON.parse(res.body),
            text: async () => res.body,
          });
        });
        window.AndroidBridge.requestAsync(id, opts.method || 'GET', url, JSON.stringify(opts.headers || {}), opts.body || '');
      });
    }
    return origFetch(url, opts);
  };
}

if ('serviceWorker' in navigator && !window.AndroidBridge) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

const settingsToggle = document.getElementById('settings-toggle');
const settingsPanel = document.getElementById('settings-panel');
const statusBadge = document.getElementById('status-badge');
const connMsg = document.getElementById('conn-msg');
const geminiKeyInput = document.getElementById('gemini-key');
const modelSelect = document.getElementById('model-select');
const tokenInput = document.getElementById('token-input');
const chatMessages = document.getElementById('chat-messages');
const chatForm = document.getElementById('chat-form');
const chatInput = document.getElementById('chat-input');
const sendBtn = document.getElementById('send-btn');

const chatToolbar = document.getElementById('chat-toolbar');
const historyBtn = document.getElementById('history-btn');
const historyDrawer = document.getElementById('history-drawer');
const resendBtn = document.getElementById('resend-btn');

let toolsList = [];
let chatSessions = [];
let activeSessionId = null;
let historyMessages = [];
let dashboardData = null;
let activeAbortController = null;
let reqId = 1;

try {
  chatSessions = JSON.parse(localStorage.getItem('kite_chat_sessions') || '[]');
  activeSessionId = localStorage.getItem('kite_active_session') || null;
  dashboardData = JSON.parse(localStorage.getItem('kite_dashboard_data') || 'null');
} catch {}

function saveSessions() {
  try {
    localStorage.setItem('kite_chat_sessions', JSON.stringify(chatSessions.slice(-20)));
    if (activeSessionId) localStorage.setItem('kite_active_session', activeSessionId);
  } catch {}
}

function renderSessionSelect() {
  historyDrawer.innerHTML = '';
  chatSessions.slice().reverse().forEach((s) => {
    const row = document.createElement('div');
    row.className = 'history-row';

    const btn = document.createElement('button');
    btn.className = 'history-item' + (s.id === activeSessionId ? ' active' : '');
    btn.textContent = s.title || 'New Chat';
    btn.addEventListener('click', () => {
      loadSession(s.id);
      historyDrawer.hidden = true;
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'history-del';
    delBtn.textContent = '🗑';
    delBtn.setAttribute('aria-label', 'Delete chat');
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      chatSessions = chatSessions.filter((item) => item.id !== s.id);
      if (activeSessionId === s.id) {
        loadSession(chatSessions[0]?.id);
      } else {
        saveSessions();
        renderSessionSelect();
      }
    });

    row.appendChild(btn);
    row.appendChild(delBtn);
    historyDrawer.appendChild(row);
  });
}

historyBtn.addEventListener('click', () => {
  renderSessionSelect();
  historyDrawer.hidden = !historyDrawer.hidden;
});

resendBtn.addEventListener('click', () => {
  const lastUser = [...historyMessages].reverse().find((m) => m.role === 'user');
  if (!lastUser) return;
  chatInput.value = lastUser.text;
  chatForm.dispatchEvent(new Event('submit'));
});

function loadSession(id) {
  let session = chatSessions.find((s) => s.id === id);
  if (!session) {
    session = { id: String(Date.now()), title: 'New Chat', messages: [] };
    chatSessions.push(session);
  }
  activeSessionId = session.id;
  historyMessages = session.messages;
  chatMessages.innerHTML = '';
  if (historyMessages.length === 0) {
    appendMessage('assistant', 'Hi! Tap ⚙ to connect your Kite account and add your Gemini API key, then ask me anything about your Kite portfolio or market data.');
  } else {
    historyMessages.forEach((m) => appendMessage(m.role, m.text));
  }
  renderSessionSelect();
  saveSessions();
}

function saveHistory() {
  const session = chatSessions.find((s) => s.id === activeSessionId);
  if (session) {
    session.messages = historyMessages.slice(-40);
    const firstUser = session.messages.find((m) => m.role === 'user');
    if (firstUser) session.title = firstUser.text.slice(0, 32) + (firstUser.text.length > 32 ? '…' : '');
    renderSessionSelect();
    saveSessions();
  }
}

document.getElementById('new-chat-btn').addEventListener('click', () => {
  const s = { id: String(Date.now()), title: 'New Chat', messages: [] };
  chatSessions.push(s);
  loadSession(s.id);
  historyDrawer.hidden = true;
});

async function loadModels() {
  const apiKey = geminiKeyInput.value.trim();
  if (!apiKey) return;
  try {
    const res = await fetch(`/api/models?key=${encodeURIComponent(apiKey)}`);
    const data = await res.json();
    if (res.ok && Array.isArray(data.models) && data.models.length > 0) {
      const saved = localStorage.getItem('gemini_model') || '';
      modelSelect.innerHTML = '';
      data.models.forEach((m) => {
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = m;
        modelSelect.appendChild(opt);
      });
      if (saved && data.models.includes(saved)) {
        modelSelect.value = saved;
      }
    }
  } catch {}
}

geminiKeyInput.value = localStorage.getItem('gemini_api_key') || '';
geminiKeyInput.addEventListener('input', () => {
  localStorage.setItem('gemini_api_key', geminiKeyInput.value.trim());
  loadModels();
});

modelSelect.addEventListener('change', () => {
  localStorage.setItem('gemini_model', modelSelect.value);
});

if (geminiKeyInput.value) loadModels();

tokenInput.value = localStorage.getItem('kite_mcp_token') || '';
tokenInput.addEventListener('input', () => {
  localStorage.setItem('kite_mcp_token', tokenInput.value.trim());
});

settingsToggle.addEventListener('click', () => {
  settingsPanel.hidden = !settingsPanel.hidden;
});

function setStatus(text, type = '') {
  statusBadge.textContent = text;
  statusBadge.className = 'badge ' + type;
}

function renderMarkdown(md) {
  const esc = md
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const lines = esc.split('\n');
  let html = '';
  let inTable = false;

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];

    // Table row
    if (/^\s*\|.*\|\s*$/.test(line)) {
      if (/^\s*\|[\s:-]+\|\s*$/.test(line)) continue; // skip separator
      const cells = line.trim().slice(1, -1).split('|').map((c) => c.trim());
      if (!inTable) {
        html += '<table><thead><tr>' + cells.map((c) => `<th>${inlineMd(c)}</th>`).join('') + '</tr></thead><tbody>';
        inTable = true;
      } else {
        html += '<tr>' + cells.map((c) => `<td>${inlineMd(c)}</td>`).join('') + '</tr>';
      }
      continue;
    } else if (inTable) {
      html += '</tbody></table>';
      inTable = false;
    }

    if (/^\[BAR:\s*(.+?)\s*\|\s*(\d+(?:\.\d+)?)%?\]$/i.test(line.trim())) {
      const m = line.trim().match(/^\[BAR:\s*(.+?)\s*\|\s*(\d+(?:\.\d+)?)%?\]$/i);
      const pct = Math.min(100, Math.max(0, parseFloat(m[2])));
      html += `<div class="bar-item"><div class="bar-head"><span>${m[1]}</span><span>${pct}%</span></div><div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div></div>`;
    } else if (/^###\s+/.test(line)) {
      html += `<h4>${inlineMd(line.replace(/^###\s+/, ''))}</h4>`;
    } else if (/^####\s+/.test(line)) {
      html += `<h5>${inlineMd(line.replace(/^####\s+/, ''))}</h5>`;
    } else if (/^---+$/.test(line.trim())) {
      html += '<hr>';
    } else if (/^\s*[-*]\s+/.test(line)) {
      html += `<div class="li">• ${inlineMd(line.replace(/^\s*[-*]\s+/, ''))}</div>`;
    } else if (/^\s*\d+\.\s+/.test(line)) {
      html += `<div class="li">${inlineMd(line.trim())}</div>`;
    } else if (line.trim() === '') {
      html += '<div class="spacer"></div>';
    } else {
      html += `<p>${inlineMd(line)}</p>`;
    }
  }
  if (inTable) html += '</tbody></table>';
  return html;
}

function inlineMd(s) {
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');
}

function appendMessage(role, text, toolCalls = []) {
  const wrapper = document.createElement('div');
  wrapper.className = `msg ${role}`;

  if (toolCalls.length > 0) {
    const tag = document.createElement('div');
    tag.className = 'tool-tag';
    tag.textContent = 'Tools: ' + toolCalls.map((t) => t.name).join(', ');
    wrapper.appendChild(tag);
  }

  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  if (role === 'assistant') {
    bubble.innerHTML = renderMarkdown(text);
  } else {
    bubble.textContent = text;
  }
  wrapper.appendChild(bubble);

  chatMessages.appendChild(wrapper);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return wrapper;
}

async function loadTools() {
  connMsg.textContent = 'Loading Kite MCP tools...';
  const token = tokenInput.value.trim();
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  try {
    const res = await fetch('/api/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: reqId++, method: 'tools/list', params: {} }),
    });
    if (res.status === 401) {
      setStatus('Unauthorized', 'err');
      connMsg.textContent = '401 Unauthorized — tap "Login with Kite".';
      return;
    }
    const data = await res.json();
    toolsList = data?.result?.tools || [];
    setStatus(`Connected (${toolsList.length} tools)`, 'ok');
    connMsg.textContent = `Loaded ${toolsList.length} Kite MCP tools.`;
  } catch (err) {
    setStatus('Error', 'err');
    connMsg.textContent = 'Error: ' + err.message;
  }
}

document.getElementById('oauth-btn').addEventListener('click', () => {
  if (window.AndroidBridge) {
    window.AndroidBridge.startOAuth();
  } else {
    window.location.href = '/api/oauth/start';
  }
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  await fetch('/api/oauth/logout', { method: 'POST' });
  localStorage.removeItem('kite_mcp_token');
  localStorage.removeItem('gemini_api_key');
  tokenInput.value = '';
  geminiKeyInput.value = '';
  toolsList = [];
  setStatus('Disconnected', '');
  connMsg.textContent = 'Logged out (Kite & Gemini key cleared).';
});

document.getElementById('connect-btn').addEventListener('click', loadTools);

chatForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (activeAbortController) {
    activeAbortController.abort();
    return;
  }
  const text = chatInput.value.trim();
  if (!text) return;

  const apiKey = geminiKeyInput.value.trim();
  if (!apiKey) {
    settingsPanel.hidden = false;
    connMsg.textContent = 'Please enter your Gemini API key first.';
    return;
  }

  chatInput.value = '';
  appendMessage('user', text);
  historyMessages.push({ role: 'user', text });
  saveHistory();

  activeAbortController = new AbortController();
  sendBtn.textContent = '■ Stop';
  const thinkingEl = appendMessage('assistant', 'Thinking...');

  try {
    const headers = { 'Content-Type': 'application/json' };
    const token = tokenInput.value.trim();
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch('/api/chat', {
      method: 'POST',
      headers,
      signal: activeAbortController.signal,
      body: JSON.stringify({
        apiKey,
        model: modelSelect.value,
        messages: historyMessages,
        tools: toolsList,
      }),
    });
    const data = await res.json();
    thinkingEl.remove();

    if (!res.ok) {
      const errMsg = typeof data.error === 'string' ? data.error : (data.error?.message || JSON.stringify(data.error) || 'Request failed');
      appendMessage('assistant', 'Error: ' + errMsg);
    } else {
      appendMessage('assistant', data.reply, data.toolCalls || []);
      historyMessages.push({ role: 'assistant', text: data.reply });
      saveHistory();

      // Sync any [BAR: ...] from chat into the Dashboard bars
      const chatBars = [...data.reply.matchAll(/\[BAR:\s*(.+?)\s*\|\s*(\d+(?:\.\d+)?)%?\]/gi)].map((m) => ({
        label: m[1],
        pct: parseFloat(m[2]),
      }));
      if (chatBars.length > 0) {
        dashboardData = dashboardData || { totalValue: 0, totalPnl: 0, mfValue: 0, cash: null, holdings: [] };
        dashboardData.bars = chatBars;
        localStorage.setItem('kite_dashboard_data', JSON.stringify(dashboardData));
        renderDashboard(dashboardData);
      }
    }
  } catch (err) {
    thinkingEl.remove();
    if (err.name === 'AbortError') {
      appendMessage('assistant', '*(Stopped)*');
    } else {
      appendMessage('assistant', 'Error: ' + err.message);
    }
  } finally {
    activeAbortController = null;
    sendBtn.textContent = 'Send';
  }
});

const tabDashboard = document.getElementById('tab-dashboard');
const tabTrade = document.getElementById('tab-trade');
const tabChat = document.getElementById('tab-chat');
const dashboardView = document.getElementById('dashboard-view');
const tradeView = document.getElementById('trade-view');

function switchTab(tab) {
  const isDash = tab === 'dashboard';
  const isTrade = tab === 'trade';
  const isChat = tab === 'chat';
  tabDashboard.classList.toggle('active', isDash);
  tabTrade.classList.toggle('active', isTrade);
  tabChat.classList.toggle('active', isChat);
  dashboardView.hidden = !isDash;
  tradeView.hidden = !isTrade;
  chatToolbar.hidden = !isChat;
  chatMessages.hidden = !isChat;
  chatForm.hidden = !isChat;
  if (!isChat) historyDrawer.hidden = true;
}

tabDashboard.addEventListener('click', () => switchTab('dashboard'));
tabTrade.addEventListener('click', () => switchTab('trade'));
tabChat.addEventListener('click', () => switchTab('chat'));

document.querySelectorAll('.chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    switchTab('chat');
    chatInput.value = btn.dataset.prompt;
    chatForm.dispatchEvent(new Event('submit'));
  });
});

async function callMcpTool(name, args = {}) {
  const token = tokenInput.value.trim();
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch('/api/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: reqId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  const data = await res.json();
  const text = data?.result?.content?.[0]?.text;
  try { return JSON.parse(text); } catch { return text; }
}

function fmtINR(n) {
  if (typeof n !== 'number' || Number.isNaN(n)) return '--';
  return '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 0 });
}

function renderDashboard(d) {
  if (!d) return;
  const holdingsListEl = document.getElementById('holdings-list');
  document.getElementById('kpi-total').textContent = fmtINR(d.totalValue);
  const pnlEl = document.getElementById('kpi-pnl');
  pnlEl.textContent = (d.totalPnl >= 0 ? '+' : '') + fmtINR(d.totalPnl);
  pnlEl.className = 'kpi-val ' + (d.totalPnl >= 0 ? 'pos' : 'neg');
  document.getElementById('kpi-mf').textContent = fmtINR(d.mfValue);
  document.getElementById('kpi-cash').textContent = d.cash !== null && d.cash !== undefined ? fmtINR(d.cash) : '--';

  const barsHtml = (d.bars || []).map((b) => {
    const pct = Math.min(100, Math.max(0, Number(b.pct) || 0));
    return `<div class="bar-item"><div class="bar-head"><span>${b.label}</span><span>${pct}%</span></div><div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div></div>`;
  }).join('');

  const oppsHtml = (d.opportunities || []).map((o) => `
    <div class="opp-card" data-prompt="${(o.action || o.title).replace(/"/g, '&quot;')}">
      <div class="opp-title">${o.title}</div>
      <div class="opp-sub">${o.impact || o.action || ''}</div>
    </div>
  `).join('');

  const eqHoldings = (d.holdings || []).filter((item) => !(item.sub || '').toLowerCase().includes('mutual'));
  const mfHoldings = (d.holdings || []).filter((item) => (item.sub || '').toLowerCase().includes('mutual'));

  const renderGroup = (title, items) => {
    if (!items.length) return '';
    return `<div class="dash-header"><h2>${title} (${items.length})</h2></div>` + items.map((item) => `
      <div class="holding-row">
        <div>
          <div class="holding-name">${item.name}</div>
          <div class="holding-sub">${item.sub || ''}</div>
        </div>
        <div class="holding-right">
          <div class="holding-name">${fmtINR(item.value)}</div>
          <div class="holding-sub ${item.pnl >= 0 ? 'pos' : 'neg'}">${item.pnl >= 0 ? '+' : ''}${fmtINR(item.pnl)}</div>
        </div>
      </div>
    `).join('');
  };

  const holdingsHtml = renderGroup('Mutual Funds', mfHoldings) + renderGroup('Stocks (Equity)', eqHoldings);

  holdingsListEl.innerHTML =
    (barsHtml ? `<div class="card">${barsHtml}</div>` : '') +
    (oppsHtml ? `<div class="dash-header"><h2>Profit &amp; Risk Actions</h2></div>${oppsHtml}` : '') +
    (holdingsHtml || '<p class="muted">No holdings found.</p>');

  holdingsListEl.querySelectorAll('.opp-card').forEach((el) => {
    el.addEventListener('click', () => {
      switchTab('chat');
      chatInput.value = el.dataset.prompt;
      chatForm.dispatchEvent(new Event('submit'));
    });
  });
}

async function refreshDashboard() {
  const holdingsListEl = document.getElementById('holdings-list');
  const apiKey = geminiKeyInput.value.trim();
  if (toolsList.length === 0) {
    holdingsListEl.innerHTML = '<p class="muted">Connect to Kite first (⚙ → Login with Kite).</p>';
    return;
  }
  if (!apiKey) {
    holdingsListEl.innerHTML = '<p class="muted">Add your Gemini API key in ⚙ to load the dashboard.</p>';
    return;
  }
  holdingsListEl.innerHTML = '<p class="muted">Loading portfolio &amp; risk analysis...</p>';

  try {
    const headers = { 'Content-Type': 'application/json' };
    const token = tokenInput.value.trim();
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch('/api/dashboard', {
      method: 'POST',
      headers,
      body: JSON.stringify({ apiKey, model: modelSelect.value, tools: toolsList }),
    });
    const d = await res.json();
    if (!res.ok) {
      const errMsg = typeof d.error === 'string' ? d.error : (d.error?.message || JSON.stringify(d.error) || 'Failed to load dashboard');
      throw new Error(errMsg);
    }

    dashboardData = d;
    localStorage.setItem('kite_dashboard_data', JSON.stringify(d));
    renderDashboard(d);
    if (d.opportunities && d.opportunities[0]) {
      notifyProposal('Kite MCP Proposal', `${d.opportunities[0].title}: ${d.opportunities[0].impact || ''}`);
    }
  } catch (err) {
    holdingsListEl.innerHTML = `<p class="muted">Error loading dashboard: ${err.message}</p>`;
  }
}

// Trade Tab logic
let tradeSide = 'BUY';
const sideBuyBtn = document.getElementById('side-buy');
const sideSellBtn = document.getElementById('side-sell');
const placeOrderBtn = document.getElementById('place-order-btn');
const tradeTypeSelect = document.getElementById('trade-type');
const tradePriceInput = document.getElementById('trade-price');

function updateSide(side) {
  tradeSide = side;
  sideBuyBtn.className = side === 'BUY' ? 'primary' : 'secondary';
  sideSellBtn.className = side === 'SELL' ? 'primary' : 'secondary';
  placeOrderBtn.textContent = `Place ${side} Order`;
}
sideBuyBtn.addEventListener('click', () => updateSide('BUY'));
sideSellBtn.addEventListener('click', () => updateSide('SELL'));

tradeTypeSelect.addEventListener('change', () => {
  tradePriceInput.disabled = tradeTypeSelect.value === 'MARKET';
});

document.getElementById('trade-search-btn').addEventListener('click', async () => {
  const symbol = document.getElementById('trade-symbol').value.trim().toUpperCase();
  const apiKey = geminiKeyInput.value.trim();
  const preview = document.getElementById('trade-preview');
  if (!symbol || !apiKey) {
    preview.hidden = false;
    preview.textContent = 'Enter a symbol and ensure your Gemini API key is set in Profile.';
    return;
  }
  preview.hidden = false;
  preview.textContent = `Fetching ${symbol} preview...`;
  try {
    const headers = { 'Content-Type': 'application/json' };
    const token = tokenInput.value.trim();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch('/api/market', {
      method: 'POST',
      headers,
      body: JSON.stringify({ symbol, apiKey, model: modelSelect.value, tools: toolsList }),
    });
    const m = await res.json();
    if (!res.ok) throw new Error(m.error || 'Preview failed');
    if (m.price && tradeTypeSelect.value === 'LIMIT') tradePriceInput.value = m.price;
    preview.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:0.25rem;">
        <strong>${m.symbol} — ₹${m.price}</strong>
        <span class="${m.changePct >= 0 ? 'pos' : 'neg'}">${m.changePct >= 0 ? '+' : ''}${m.changePct}% (${m.trend})</span>
      </div>
      ${renderSparkline(m.series)}
      <div class="muted">Support: ₹${m.support} • Resistance: ₹${m.resistance}</div>
    `;
  } catch (err) {
    preview.textContent = 'Error: ' + err.message;
  }
});

placeOrderBtn.addEventListener('click', async () => {
  const symbol = document.getElementById('trade-symbol').value.trim().toUpperCase();
  const exchange = document.getElementById('trade-exchange').value;
  const quantity = Number(document.getElementById('trade-qty').value);
  const product = document.getElementById('trade-product').value;
  const order_type = tradeTypeSelect.value;
  const price = order_type === 'LIMIT' ? Number(tradePriceInput.value) : 0;
  const out = document.getElementById('trade-output');

  if (!symbol || quantity < 1) {
    out.hidden = false;
    out.textContent = 'Enter a valid symbol and quantity.';
    return;
  }
  if (!confirm(`${tradeSide} ${quantity} ${symbol} (${exchange}, ${order_type}${order_type === 'LIMIT' ? ' @ ₹' + price : ''})?`)) return;

  out.hidden = false;
  out.textContent = 'Submitting order...';
  try {
    const headers = { 'Content-Type': 'application/json' };
    const token = tokenInput.value.trim();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch('/api/cud', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        toolName: 'orders',
        arguments: { mode: 'place', tradingsymbol: symbol, exchange, transaction_type: tradeSide, quantity, product, order_type, price },
      }),
    });
    out.textContent = JSON.stringify(await res.json(), null, 2);
  } catch (err) {
    out.textContent = 'Error: ' + err.message;
  }
});

// Proposal Notifications
function notifyProposal(title, body) {
  if (window.AndroidBridge && window.AndroidBridge.showNotification) {
    window.AndroidBridge.showNotification(title, body);
  } else if ('Notification' in window && Notification.permission === 'granted') {
    new Notification(title, { body });
  }
}

document.getElementById('enable-notif-btn').addEventListener('click', async () => {
  const statusEl = document.getElementById('notif-status');
  if (window.AndroidBridge && window.AndroidBridge.showNotification) {
    statusEl.textContent = '🔔 Proposal notifications enabled!';
    notifyProposal('Kite MCP Chat', 'Proposal & 9:15 AM Market Open notifications are active!');
    return;
  }
  if (!('Notification' in window)) {
    statusEl.textContent = 'Notifications are not supported in this WebView/browser.';
    return;
  }
  const perm = await Notification.requestPermission();
  statusEl.textContent = perm === 'granted' ? '🔔 Proposal notifications enabled!' : `Permission: ${perm}`;
  if (perm === 'granted') notifyProposal('Kite MCP Chat', 'Proposal notifications are active!');
});

// Restore saved chat session & dashboard on startup
loadSession(activeSessionId || (chatSessions[0]?.id));
if (dashboardData) {
  renderDashboard(dashboardData);
}

document.getElementById('refresh-dash-btn').addEventListener('click', refreshDashboard);

function renderSparkline(series) {
  if (!Array.isArray(series) || series.length < 2) return '';
  const w = 280, h = 64, pad = 4;
  const min = Math.min(...series), max = Math.max(...series);
  const range = max - min || 1;
  const pts = series.map((v, i) => {
    const x = pad + (i / (series.length - 1)) * (w - pad * 2);
    const y = h - pad - ((v - min) / range) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const color = series[series.length - 1] >= series[0] ? '#22c55e' : '#ef4444';
  return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:64px;margin:0.4rem 0;"><polyline fill="none" stroke="${color}" stroke-width="2.5" points="${pts}"/></svg>`;
}

document.getElementById('analyze-market-btn').addEventListener('click', async () => {
  const symbol = document.getElementById('market-symbol').value.trim();
  const apiKey = geminiKeyInput.value.trim();
  const out = document.getElementById('market-result');
  if (!symbol || !apiKey) {
    out.textContent = 'Enter a symbol and ensure your Gemini API key is set in ⚙.';
    return;
  }
  out.textContent = `Researching ${symbol}...`;
  try {
    const headers = { 'Content-Type': 'application/json' };
    const token = tokenInput.value.trim();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch('/api/market', {
      method: 'POST',
      headers,
      body: JSON.stringify({ symbol, apiKey, model: modelSelect.value, tools: toolsList }),
    });
    const m = await res.json();
    if (!res.ok) throw new Error(m.error || 'Market analysis failed');
    out.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong>${m.symbol} — ₹${m.price}</strong>
        <span class="${m.changePct >= 0 ? 'pos' : 'neg'}">${m.changePct >= 0 ? '+' : ''}${m.changePct}% (${m.trend})</span>
      </div>
      ${renderSparkline(m.series)}
      <div class="muted">Support: ₹${m.support} • Resistance: ₹${m.resistance}</div>
      <div style="margin-top:0.35rem;color:var(--text);">${m.prediction}</div>
    `;
  } catch (err) {
    out.textContent = 'Error: ' + err.message;
  }
});

document.getElementById('cud-run-btn').addEventListener('click', async () => {
  const toolName = document.getElementById('cud-tool').value;
  const mode = document.getElementById('cud-mode').value;
  const rawArgs = document.getElementById('cud-args').value.trim() || '{}';
  const out = document.getElementById('cud-output');
  let args;
  try { args = JSON.parse(rawArgs); } catch (e) { out.hidden = false; out.textContent = 'Invalid JSON: ' + e.message; return; }
  args.mode = args.mode || mode;
  if (!confirm(`Execute ${mode.toUpperCase()} on ${toolName}?`)) return;
  out.hidden = false;
  out.textContent = 'Executing...';
  try {
    const headers = { 'Content-Type': 'application/json' };
    const token = tokenInput.value.trim();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch('/api/cud', {
      method: 'POST',
      headers,
      body: JSON.stringify({ toolName, arguments: args }),
    });
    out.textContent = JSON.stringify(await res.json(), null, 2);
  } catch (err) {
    out.textContent = 'Error: ' + err.message;
  }
});

(async function initOAuth() {
  if (window.location.hash.includes('oauth=error')) {
    const params = new URLSearchParams(window.location.hash.slice(1));
    setStatus('Auth Error', 'err');
    connMsg.textContent = 'OAuth error: ' + (params.get('msg') || 'Unknown error');
    history.replaceState(null, '', '/');
    return;
  }
  if (window.location.hash.includes('oauth=success')) {
    history.replaceState(null, '', '/');
    await loadTools();
    return;
  }
  try {
    const res = await fetch('/api/oauth/status');
    const data = await res.json();
    if (data.authenticated) {
      await loadTools();
    }
    if (!data.authenticated || !geminiKeyInput.value.trim()) {
      settingsPanel.hidden = false;
    }
  } catch {
    settingsPanel.hidden = false;
  }
})();
