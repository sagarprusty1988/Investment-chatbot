const PROVIDERS = {
  google: {
    id: 'google',
    label: 'Google (Gemini)',
    defaultModel: 'gemini-2.5-flash',
    keyPlaceholder: 'AIza...',
    helpUrl: 'https://aistudio.google.com/apikey',
    helpLabel: 'Get Gemini Key ↗',
    fallbackModels: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
  },
  openai: {
    id: 'openai',
    label: 'ChatGPT (OpenAI)',
    defaultModel: 'gpt-4o-mini',
    keyPlaceholder: 'sk-...',
    helpUrl: 'https://platform.openai.com/api-keys',
    helpLabel: 'Get OpenAI Key ↗',
    fallbackModels: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1', 'o3-mini'],
  },
  anthropic: {
    id: 'anthropic',
    label: 'Claude (Anthropic)',
    defaultModel: 'claude-3-5-sonnet-latest',
    keyPlaceholder: 'sk-ant-...',
    helpUrl: 'https://console.anthropic.com/settings/keys',
    helpLabel: 'Get Claude Key ↗',
    fallbackModels: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest'],
  },
  mock: {
    id: 'mock',
    label: 'Local Sandbox (Mock AI)',
    defaultModel: 'mahalanobis-sandbox-v1',
    keyPlaceholder: 'No API key needed in Sandbox mode',
    helpUrl: '',
    helpLabel: 'Offline Test Mode',
    fallbackModels: ['mahalanobis-sandbox-v1'],
  },
};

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

function getProviderMeta(providerId = 'google') {
  return PROVIDERS[providerId] || PROVIDERS.google;
}

async function listProviderModels(providerId, apiKey) {
  const provider = PROVIDERS[providerId] ? providerId : 'google';

  if (provider === 'mock') {
    return { provider, models: PROVIDERS.mock.fallbackModels };
  }
  if (!apiKey) {
    const err = new Error('API key required');
    err.status = 400;
    throw err;
  }

  if (provider === 'google') {
    const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
    const gData = await gRes.json();
    if (!gRes.ok) {
      const err = new Error(gData.error?.message || 'Failed to fetch Gemini models');
      err.status = gRes.status;
      throw err;
    }
    const models = (gData.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => m.name.replace(/^models\//, ''));
    return { provider, models: models.length ? models : PROVIDERS.google.fallbackModels };
  }

  if (provider === 'openai') {
    const oRes = await fetch('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const oData = await oRes.json();
    if (!oRes.ok) {
      const err = new Error(oData.error?.message || 'Failed to fetch OpenAI models');
      err.status = oRes.status;
      throw err;
    }
    const models = (oData.data || [])
      .map((m) => m.id)
      .filter((id) => /^(gpt-|o1|o3|o4)/.test(id))
      .sort();
    return { provider, models: models.length ? models : PROVIDERS.openai.fallbackModels };
  }

  if (provider === 'anthropic') {
    const aRes = await fetch('https://api.anthropic.com/v1/models', {
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
    });
    if (!aRes.ok) {
      let msg = 'Failed to fetch Claude models';
      try {
        const errData = await aRes.json();
        msg = errData.error?.message || msg;
      } catch {}
      const err = new Error(msg);
      err.status = aRes.status;
      throw err;
    }
    const aData = await aRes.json();
    const models = (aData.data || []).map((m) => m.id);
    return { provider, models: models.length ? models : PROVIDERS.anthropic.fallbackModels };
  }

  return { provider, models: [] };
}

function buildMockReply({ mode, symbol, messages, plan }) {
  const activeNames = plan.activeAgents.map((a) => a.name).join(' → ') || 'None';
  if (mode === 'dashboard') {
    return JSON.stringify({
      totalValue: 485200,
      totalPnl: 42350,
      mfValue: 265000,
      cash: 58400,
      riskScore: 42,
      riskLabel: 'Balanced (Sandbox)',
      bars: [
        { label: 'Mutual Funds', pct: 55 },
        { label: 'Direct Equity', pct: 45 },
        { label: 'Concentration Risk', pct: 34 },
      ],
      opportunities: [
        { title: 'INFY Dip GTT Candidate', action: 'Stage 10 shares GTT @ ₹1,478 (Dry-Run)', impact: 'Confluence 86/100 • Cash Ready' },
        { title: 'IT Sector Cap Check', action: 'Verify IT weight stays under 25% cap', impact: 'Brahmagupta Rule: 18% current' },
      ],
      holdings: [
        { name: 'PARAG PARIKH FLEXI CAP', sub: 'Mutual Fund • Sandbox', value: 165000, pnl: 21400 },
        { name: 'INFY', sub: 'NSE Equity • 40 qty', value: 59400, pnl: 6200 },
        { name: 'SUNPHARMA', sub: 'NSE Equity • 32 qty', value: 56800, pnl: 8450 },
      ],
    });
  }
  if (mode === 'market') {
    const cleanSym = (symbol || 'INFY').toUpperCase();
    return JSON.stringify({
      symbol: cleanSym,
      price: 1485,
      changePct: 1.42,
      trend: 'Accumulation (Sandbox)',
      support: 1460,
      resistance: 1535,
      prediction: `[Sandbox ${activeNames}] Holding above 200-DMA support; Bull 55% / Base 30% / Bear 15%.`,
      series: [1442, 1450, 1448, 1461, 1468, 1474, 1470, 1481, 1485],
    });
  }

  const lastMsg = messages[messages.length - 1]?.text || '';
  return [
    `### Sandbox Desk (${activeNames})`,
    `- **Execution Mode:** \`${plan.executionMode}\``,
    `- **Prompt Received:** ${lastMsg || 'Portfolio check'}`,
    plan.selectedAgents.includes('shakuntala')
      ? '- **Shakuntala:** Sample Nifty/Equity regime healthy; INFY near support ₹1,478.'
      : '- **Shakuntala:** *(Unchecked — skipped quantitative check)*',
    plan.selectedAgents.includes('aryabhata')
      ? '- **Aryabhata:** Q3 guidance stable; no adverse SEBI/NSE headlines.'
      : '- **Aryabhata:** *(Unchecked — skipped fundamental catalyst check)*',
    plan.selectedAgents.includes('bhaskara')
      ? '- **Bhaskara:** Sandbox investable surplus ₹58,400 ready.'
      : '- **Bhaskara:** *(Unchecked — skipped bank/margin readiness)*',
    plan.selectedAgents.includes('ramanujan')
      ? '- **Ramanujan:** Confluence **84/100** (Bull 0.55 / Base 0.30 / Bear 0.15).'
      : '- **Ramanujan:** *(Unchecked — skipped scenario synthesis)*',
    plan.selectedAgents.includes('brahmagupta')
      ? '- **Brahmagupta:** Position caps OK (Single <= 12%, Sector <= 25%).'
      : '- **Brahmagupta:** *(Unchecked — live trading locked)*',
    '',
    '[BAR: Sandbox Confluence | 84%]',
    '[BAR: Capital Readiness | 78%]',
  ].join('\n');
}

async function runGoogleTurn({ apiKey, model, systemPrompt, messages, tools, executeMcpTool }) {
  const functionDeclarations = tools.map((t) => ({
    name: t.name,
    description: t.description || '',
    parameters: sanitizeSchema(t.inputSchema || { type: 'object', properties: {} }),
  }));

  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.text }],
  }));

  const toolCallsLog = [];
  const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  for (let step = 0; step < 5; step++) {
    const body = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
    };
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
      const err = new Error(gData.error?.message || 'Gemini API error');
      err.status = gRes.status;
      throw err;
    }

    const parts = gData.candidates?.[0]?.content?.parts || [];
    const fnCallParts = parts.filter((p) => p.functionCall);

    if (fnCallParts.length === 0) {
      const reply = parts.map((p) => p.text || '').join('\n').trim() || '(No response)';
      return { reply, toolCalls: toolCallsLog };
    }

    const fnResponses = await Promise.all(
      fnCallParts.map(async (fnCallPart) => {
        const { name, args } = fnCallPart.functionCall;
        toolCallsLog.push({ name, args: args || {} });
        const result = await executeMcpTool(name, args || {});
        return { functionResponse: { name, response: { result } } };
      })
    );

    contents.push({ role: 'model', parts: fnCallParts });
    contents.push({ role: 'user', parts: fnResponses });
  }

  return { reply: 'Reached maximum tool call steps.', toolCalls: toolCallsLog };
}

async function runOpenAITurn({ apiKey, model, systemPrompt, messages, tools, executeMcpTool }) {
  const openAiTools = tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description || '',
      parameters: sanitizeSchema(t.inputSchema || { type: 'object', properties: {} }),
    },
  }));

  const chatMessages = [
    { role: 'system', content: systemPrompt },
    ...messages.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.text,
    })),
  ];

  const toolCallsLog = [];

  for (let step = 0; step < 5; step++) {
    const body = { model, messages: chatMessages };
    if (openAiTools.length > 0) body.tools = openAiTools;

    const oRes = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });
    const oData = await oRes.json();
    if (!oRes.ok) {
      const err = new Error(oData.error?.message || 'OpenAI API error');
      err.status = oRes.status;
      throw err;
    }

    const msg = oData.choices?.[0]?.message || {};
    const toolCalls = msg.tool_calls || [];

    if (toolCalls.length === 0) {
      return { reply: (msg.content || '').trim() || '(No response)', toolCalls: toolCallsLog };
    }

    chatMessages.push({
      role: 'assistant',
      content: msg.content || null,
      tool_calls: toolCalls,
    });

    const toolMsgs = await Promise.all(
      toolCalls.map(async (tc) => {
        const name = tc.function?.name;
        let args = {};
        try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {}
        toolCallsLog.push({ name, args });
        const result = await executeMcpTool(name, args);
        return {
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(result),
        };
      })
    );
    chatMessages.push(...toolMsgs);
  }

  return { reply: 'Reached maximum tool call steps.', toolCalls: toolCallsLog };
}

async function runAnthropicTurn({ apiKey, model, systemPrompt, messages, tools, executeMcpTool }) {
  const anthropicTools = tools.map((t) => ({
    name: t.name,
    description: t.description || '',
    input_schema: sanitizeSchema(t.inputSchema || { type: 'object', properties: {} }),
  }));

  const anthropicMessages = messages.map((m) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: m.text,
  }));

  const toolCallsLog = [];

  for (let step = 0; step < 5; step++) {
    const body = {
      model,
      max_tokens: 2048,
      system: systemPrompt,
      messages: anthropicMessages,
    };
    if (anthropicTools.length > 0) body.tools = anthropicTools;

    const aRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });
    const aData = await aRes.json();
    if (!aRes.ok) {
      const err = new Error(aData.error?.message || 'Anthropic API error');
      err.status = aRes.status;
      throw err;
    }

    const content = aData.content || [];
    const toolUses = content.filter((b) => b.type === 'tool_use');

    if (toolUses.length === 0) {
      const reply = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim() || '(No response)';
      return { reply, toolCalls: toolCallsLog };
    }

    anthropicMessages.push({ role: 'assistant', content });

    const toolResults = await Promise.all(
      toolUses.map(async (tu) => {
        toolCallsLog.push({ name: tu.name, args: tu.input || {} });
        const result = await executeMcpTool(tu.name, tu.input || {});
        return {
          type: 'tool_result',
          tool_use_id: tu.id,
          content: JSON.stringify(result),
        };
      })
    );

    anthropicMessages.push({ role: 'user', content: toolResults });
  }

  return { reply: 'Reached maximum tool call steps.', toolCalls: toolCallsLog };
}

async function runAgentTurn({
  provider = 'google',
  apiKey,
  model,
  systemPrompt,
  messages = [],
  tools = [],
  executeMcpTool,
  mode = 'chat',
  symbol = '',
  plan,
}) {
  const meta = getProviderMeta(provider);
  const resolvedModel = model || meta.defaultModel;

  if (provider === 'mock') {
    return {
      reply: buildMockReply({ mode, symbol, messages, plan }),
      toolCalls: [],
      provider: 'mock',
      model: resolvedModel,
    };
  }

  if (!apiKey) {
    const err = new Error(`${meta.label} API key is required`);
    err.status = 400;
    throw err;
  }

  const fn = provider === 'openai'
    ? runOpenAITurn
    : provider === 'anthropic'
      ? runAnthropicTurn
      : runGoogleTurn;

  const result = await fn({
    apiKey,
    model: resolvedModel,
    systemPrompt,
    messages,
    tools,
    executeMcpTool,
  });

  return {
    ...result,
    provider: meta.id,
    model: resolvedModel,
  };
}

module.exports = {
  PROVIDERS,
  sanitizeSchema,
  getProviderMeta,
  listProviderModels,
  runAgentTurn,
};
