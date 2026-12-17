const AGENT_ROSTER = [
  {
    id: 'aryabhata',
    name: 'Aryabhata',
    epithet: 'Āryabhaṭa',
    role: 'Catalyst & Fundamental Researcher',
    description: 'Synthesizes thesis alignment, regulatory/earnings catalysts, and fundamental risks.',
    defaultEnabled: true,
    stage: 1,
    scope: 'research',
  },
  {
    id: 'shakuntala',
    name: 'Shakuntala',
    epithet: 'Shakuntala Devi',
    role: 'Quantitative & Market Regime Analyst',
    description: 'Analyzes Kite quotes, OHLC trends, support/resistance, RSI/ATR, and portfolio weights.',
    defaultEnabled: true,
    stage: 1,
    scope: 'quant',
  },
  {
    id: 'bhaskara',
    name: 'Bhaskara',
    epithet: 'Bhāskarācārya II',
    role: 'Capital & Cashflow Readiness Analyst',
    description: 'Checks Kite margins and bank investable surplus without exposing raw transactions.',
    defaultEnabled: true,
    stage: 2,
    scope: 'capital',
  },
  {
    id: 'ramanujan',
    name: 'Ramanujan',
    epithet: 'Srinivasa Ramanujan',
    role: 'Scenario & Confluence Synthesizer',
    description: 'Produces Bull/Base/Bear probabilities (sum = 1.0), invalidation levels, and 0-100 confluence scores.',
    defaultEnabled: true,
    stage: 3,
    scope: 'synthesis',
  },
  {
    id: 'brahmagupta',
    name: 'Brahmagupta',
    epithet: 'Brahmagupta',
    role: 'Deterministic Risk & HITL Gatekeeper',
    description: 'Enforces position/sector/risk caps and gates live Kite orders & GTT placement.',
    defaultEnabled: true,
    stage: 4,
    scope: 'risk_gate',
  },
  {
    id: 'mahalanobis',
    name: 'Mahalanobis',
    epithet: 'P. C. Mahalanobis',
    role: 'Local Testing & QA Verification Agent',
    description: 'Audits schemas, math invariants, sandbox safety locks, and localhost test assertions.',
    defaultEnabled: true,
    stage: 5,
    scope: 'testing',
  },
];

const AGENT_PRESETS = {
  full: ['aryabhata', 'shakuntala', 'bhaskara', 'ramanujan', 'brahmagupta', 'mahalanobis'],
  quant: ['shakuntala', 'ramanujan', 'brahmagupta'],
  sandbox_qa: ['aryabhata', 'shakuntala', 'bhaskara', 'ramanujan', 'mahalanobis'],
};

const VALID_IDS = new Set(AGENT_ROSTER.map((a) => a.id));

function normalizeSelectedAgents(selected) {
  if (!Array.isArray(selected)) {
    return AGENT_ROSTER.filter((a) => a.defaultEnabled).map((a) => a.id);
  }
  const seen = new Set();
  const normalized = [];
  for (const id of selected) {
    if (typeof id === 'string' && VALID_IDS.has(id) && !seen.has(id)) {
      seen.add(id);
      normalized.push(id);
    }
  }
  return normalized;
}

function resolveExecutionPlan(selectedAgents, options = {}) {
  const sandboxMode = Boolean(options.sandboxMode);
  const activeIds = normalizeSelectedAgents(selectedAgents);
  const activeSet = new Set(activeIds);

  const activeAgents = AGENT_ROSTER
    .filter((a) => activeSet.has(a.id))
    .sort((a, b) => a.stage - b.stage);

  const warnings = [];
  if (activeIds.length === 0) {
    warnings.push('No agents selected. Select at least one mathematician agent to analyze or chat.');
  }
  if (activeSet.has('ramanujan') && !activeSet.has('aryabhata') && !activeSet.has('shakuntala')) {
    warnings.push('Ramanujan is active without Aryabhata or Shakuntala; scenario synthesis will run in PARTIAL_CONTEXT.');
  }
  if (!activeSet.has('brahmagupta')) {
    warnings.push('Brahmagupta (Risk Gatekeeper) is unchecked — live order & GTT execution is locked to DRY_RUN_ONLY.');
  }
  if (sandboxMode) {
    warnings.push('Local Sandbox Mode is active — orders and GTTs are simulated without calling live Kite execution.');
  }

  const executionAllowed = activeSet.has('brahmagupta') && !sandboxMode;

  return {
    selectedAgents: activeIds,
    activeAgents: activeAgents.map((a) => ({
      id: a.id,
      name: a.name,
      role: a.role,
      scope: a.scope,
    })),
    sandboxMode,
    executionAllowed,
    executionMode: executionAllowed ? 'HITL_GATED' : 'DRY_RUN_ONLY',
    qaEnabled: activeSet.has('mahalanobis'),
    warnings,
  };
}

function buildControlledSystemPrompt(plan) {
  const lines = [
    'You are a controlled multi-agent Indian equity & portfolio desk.',
    `Execution Mode: ${plan.executionMode} (Sandbox=${plan.sandboxMode}).`,
  ];

  if (plan.activeAgents.length === 0) {
    lines.push('No specialist agents are enabled. Politely ask the user to select at least one agent checkbox.');
    return lines.join('\n');
  }

  lines.push('ONLY perform work belonging to the active checked agents below:');
  for (const agent of plan.activeAgents) {
    if (agent.id === 'aryabhata') {
      lines.push('- [Aryabhata | Fundamental Researcher]: Cover thesis alignment, catalysts, and fundamental risks.');
    } else if (agent.id === 'shakuntala') {
      lines.push('- [Shakuntala | Quantitative Analyst]: Use Kite market/holdings tools for prices, trends, support/resistance, and portfolio weights.');
    } else if (agent.id === 'bhaskara') {
      lines.push('- [Bhaskara | Capital Readiness]: Check Kite available margins and capital sufficiency before sizing.');
    } else if (agent.id === 'ramanujan') {
      lines.push('- [Ramanujan | Scenario Synthesizer]: Summarize Bull/Base/Bear scenarios (probabilities summing to 1.0) and key invalidation price.');
    } else if (agent.id === 'brahmagupta') {
      lines.push('- [Brahmagupta | Risk Gatekeeper]: Enforce <=12% single-stock cap, <=25% sector cap, <=1% trade risk, and require confirmation before any order.');
    } else if (agent.id === 'mahalanobis') {
      lines.push('- [Mahalanobis | Local QA Verifier]: Keep claims grounded strictly in observed tool numbers; state assumptions clearly.');
    }
  }

  if (!plan.executionAllowed) {
    lines.push('CRITICAL SAFETY RULE: Live order/GTT execution is LOCKED (DRY_RUN_ONLY). Never claim a live order was placed.');
  }

  lines.push(
    'Format concisely with bullet points, tables, and [BAR: Label | NN%] lines (0-100) for allocations or risk scores.'
  );

  return lines.join('\n');
}

function runMahalanobisAudit({ plan, reply = '', toolCalls = [], data = null }) {
  const checks = [];

  checks.push({
    id: 'agent_selection_non_empty',
    passed: plan.selectedAgents.length > 0,
    detail: `${plan.selectedAgents.length} agent(s) active: ${plan.selectedAgents.join(', ') || 'none'}`,
  });

  checks.push({
    id: 'brahmagupta_execution_lock',
    passed: plan.selectedAgents.includes('brahmagupta') || !plan.executionAllowed,
    detail: plan.executionAllowed
      ? 'Brahmagupta active; HITL execution gate enabled'
      : 'Execution locked to DRY_RUN_ONLY',
  });

  const barMatches = [...String(reply).matchAll(/\[BAR:\s*(.+?)\s*\|\s*(-?\d+(?:\.\d+)?)%?\]/gi)];
  const invalidBars = barMatches.filter((m) => {
    const v = Number(m[2]);
    return Number.isNaN(v) || v < 0 || v > 100;
  });
  checks.push({
    id: 'visual_bar_bounds',
    passed: invalidBars.length === 0,
    detail: barMatches.length === 0
      ? 'No [BAR] directives in output'
      : `${barMatches.length} [BAR] directive(s) validated within 0-100%`,
  });

  if (data && Array.isArray(data.scenarios)) {
    const probSum = data.scenarios.reduce((acc, s) => acc + (Number(s.probability) || 0), 0);
    checks.push({
      id: 'ramanujan_probability_sum',
      passed: Math.abs(probSum - 1) <= 0.01,
      detail: `Scenario probability sum = ${probSum.toFixed(3)}`,
    });
  }

  const allPassed = checks.every((c) => c.passed);
  return {
    agent: 'Mahalanobis',
    status: allPassed ? 'PASS' : 'FAIL',
    timestamp: new Date().toISOString(),
    toolCallCount: Array.isArray(toolCalls) ? toolCalls.length : 0,
    checks,
  };
}

module.exports = {
  AGENT_ROSTER,
  AGENT_PRESETS,
  normalizeSelectedAgents,
  resolveExecutionPlan,
  buildControlledSystemPrompt,
  runMahalanobisAudit,
};
