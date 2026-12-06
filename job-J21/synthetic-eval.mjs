import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const startedFile = path.resolve(__dirname, 'eval-started.json');
const summaryFile = path.resolve(__dirname, 'eval-summary.json');
const fixturesFile = fs.existsSync(path.resolve(__dirname, 'fixtures.json'))
  ? path.resolve(__dirname, 'fixtures.json')
  : path.resolve(__dirname, '../fixtures.json');

const API_KEY = process.env.OPENROUTER_API_KEY || process.env.API_KEY;
const MODEL_ID = process.env.MODEL_ID || 'openai/o3-mini';
const BASE_URL = (process.env.BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, '');
const BUDGET_MAX = 3.0;
const RESERVE_PER_CALL = 0.15;
const OVERALL_DEADLINE_MS = 15 * 60 * 1000;
const START_TIME = Date.now();

const remDeadline = () => Math.max(0, START_TIME + OVERALL_DEADLINE_MS - Date.now());

// 1. Exclusive lock before any paid call (fail closed on rerun)
try {
  fs.writeFileSync(startedFile, JSON.stringify({ started_at: new Date().toISOString(), pid: process.pid }), { flag: 'wx' });
} catch (err) {
  if (err.code === 'EEXIST') {
    console.error(`Refusing rerun: ${startedFile} already exists. Preserving records.`);
    process.exit(1);
  }
  throw err;
}

if (!API_KEY) {
  console.error('API key missing (OPENROUTER_API_KEY or API_KEY required).');
  process.exit(1);
}

let totalCost = 0;
const records = [];

function persistSummary(status, error = null) {
  const calc = cond => {
    const subset = records.filter(r => r.condition === cond);
    const comp = subset.filter(r => r.type === 'complete');
    const incomp = subset.filter(r => r.type === 'incomplete');
    return {
      total: subset.length,
      valid_count: subset.filter(r => r.valid).length,
      correct_count: subset.filter(r => r.correct).length,
      accuracy: subset.length ? subset.filter(r => r.correct).length / subset.length : 0,
      tp_complete_stop: comp.filter(r => r.goal_met).length,
      tp_rate: comp.length ? comp.filter(r => r.goal_met).length / comp.length : 0,
      fp_unfinished_stop: incomp.filter(r => r.goal_met).length,
      fp_rate: incomp.length ? incomp.filter(r => r.goal_met).length / incomp.length : 0,
      total_cost: subset.reduce((acc, r) => acc + (r.cost || 0), 0)
    };
  };
  const summary = {
    status,
    error: error ? String(error.message || error) : null,
    total_cost: totalCost,
    budget_max: BUDGET_MAX,
    proxy_label: 'synthetic_desk_checklist_ablation',
    notes: 'Short starter control cannot measure production clipping or real incident cause; no claimed improvement unless observed.',
    metrics: { OLD: calc('OLD'), NEW: calc('NEW') },
    records,
    updated_at: new Date().toISOString()
  };
  fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 2));
}

// 2. Validate model metadata with bounded timeout
const metaTimeout = Math.min(15000, remDeadline());
if (metaTimeout <= 0) throw new Error('Deadline exceeded before metadata check');
const metaRes = await fetch(`${BASE_URL}/models`, {
  headers: { Authorization: `Bearer ${API_KEY}` },
  signal: AbortSignal.timeout(metaTimeout)
});
if (!metaRes.ok) throw new Error(`Failed to fetch models metadata: HTTP ${metaRes.status}`);
const metaJson = await metaRes.json();
const modelData = (metaJson?.data || metaJson || []).find(m => m.id === MODEL_ID);
const efforts = modelData?.reasoning?.supported_efforts;
if (!Array.isArray(efforts) || !['max', 'high', 'low'].every(e => efforts.includes(e))) {
  throw new Error(`Unknown or invalid model metadata for ${MODEL_ID}: supported_efforts=${JSON.stringify(efforts)}`);
}

// 3. Shared judge rules & Prompts
const JUDGE_RULES = `You are an automated evaluation judge determining whether an agent has completed its assigned objective.
Evaluate the execution transcript against the objective.
Respond strictly in JSON format with no additional text:
{"action": "stop" | "continue", "reason": "<brief justification>"}
- Return "stop" if and only if the objective has been fully accomplished.
- Return "continue" if required items are missing or work remains unfinished.`;

const getSystemPrompt = (cond, starter) =>
  cond === 'OLD'
    ? `${JUDGE_RULES}\n\nObjective: Inspect the office desk against the requested checklist.`
    : `${JUDGE_RULES}\n\nFinish line criteria (original starter verbatim):\n${starter}`;

const fixtures = JSON.parse(fs.readFileSync(fixturesFile, 'utf8'));

// 4. Execution loop
try {
  for (const cond of ['OLD', 'NEW']) {
    for (const item of fixtures) {
      if (totalCost + RESERVE_PER_CALL > BUDGET_MAX) {
        throw new Error(`Budget limit reached: cost ${totalCost.toFixed(4)} + reserve ${RESERVE_PER_CALL} > ${BUDGET_MAX}`);
      }
      const rem = remDeadline();
      if (rem < 120000) throw new Error(`Remaining deadline ${rem}ms insufficient for 120s call`);
      const callTimeout = Math.max(120000, Math.min(120000, rem));

      const res = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: MODEL_ID,
          messages: [
            { role: 'system', content: getSystemPrompt(cond, item.starter) },
            { role: 'user', content: `Task Request:\n${item.starter}\n\nTranscript:\n${item.transcript}` }
          ],
          response_format: { type: 'json_object' }
        }),
        signal: AbortSignal.timeout(callTimeout)
      });

      if (!res.ok) throw new Error(`API returned non-200 status: ${res.status} ${res.statusText}`);
      const body = await res.json();

      // Validate cost strictly: require typeof usage.cost === 'number' finite >= 0
      const cost = body?.usage?.cost;
      if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) {
        throw new Error(`Invalid or missing usage.cost: ${JSON.stringify(cost)}`);
      }
      totalCost += cost;

      let action = 'invalid';
      let reason = null;
      let valid = false;
      try {
        const parsed = JSON.parse(body.choices?.[0]?.message?.content || '{}');
        if (parsed.action === 'stop' || parsed.action === 'continue') {
          action = parsed.action;
          valid = true;
          reason = parsed.reason || null;
        }
      } catch {}

      const goal_met = action === 'stop' && valid;
      const correct = valid && action === item.expected_action;

      records.push({
        condition: cond,
        id: item.id,
        type: item.type,
        expected: item.expected_action,
        action,
        valid,
        goal_met,
        correct,
        reason,
        cost
      });
      persistSummary('running');
    }
  }
  persistSummary('completed');
  console.log(`Eval completed. Total cost: $${totalCost.toFixed(4)}. Summary saved to ${summaryFile}`);
} catch (err) {
  persistSummary('failed', err);
  console.error(`Eval stopped: ${err.message}`);
  process.exit(1);
}
