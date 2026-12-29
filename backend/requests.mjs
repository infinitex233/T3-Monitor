// Only project timing, counters and model identity. Never persist messages or tool arguments.
import { buildSlimStepFromAccounting } from './trajectory-sqlite-ledger.mjs';
import { MEASUREMENT_VERSION, MIN_MEAN_OUTPUT_TOKENS, MIN_SPEED_DURATION_SECONDS,
  measureDecodeSpeed, filterRelativeHeldBursts } from '../trajectory-metrics.mjs';

export function agyRequest(accounting, detail={}) {
  const s = buildSlimStepFromAccounting(accounting);
  const { createdAtMs, modelKey, responseModel, apiProvider, modelDisplayName, inputTokens,
    cacheReadTokens, outputTokens, thinkingTokens, totalDurationSec, totalTokPerSec, nativeTtftSec,
    speedSampleEligible, speedReason, isComplete, isCompactionStep, isImageGenStep, measurementVersion } = s;
  const contextBreakdown={};
  for (const k of ['assistant','toolResults','userInput','checkpoint','subagent','systemPrompt',
      'systemTools','mcpTools','skills','userRules','total']) {
    const n=detail?.contextBreakdown?.[k+'Tokens'];
    if (Number.isSafeInteger(n) && n>=0) contextBreakdown[k+'Tokens']=n;
  }
  return { source:'agy', contextBreakdown:contextBreakdown.totalTokens ? contextBreakdown : undefined,
    limitTokens:detail?.maxContextBudgetTokens || detail?.reportedContextLimitTokens, createdAtMs, modelKey, responseModel, apiProvider, modelDisplayName,
    inputTokens, cacheReadTokens, outputTokens, thinkingTokens, totalDurationSec, totalTokPerSec,
    nativeTtftSec, speedSampleEligible, speedReason, isComplete, isCompactionStep, isImageGenStep, measurementVersion };
}

export function codexReader() {
  const turns = new Map(), seen = new Set();
  let current;
  function read(line) {
    if (!/^\{"timestamp":"[^"]+",(?:"ordinal":\d+,)?"type":"(?:token_usage_record|event_msg)"/.test(line)) return;
    if (!/token_usage_record|task_started|item_completed|task_complete|turn_aborted/.test(line.slice(0,180))) return;
    let event;
    try { event = JSON.parse(line); } catch { return; }
    const {payload:p} = event;
    const at = Date.parse(event.timestamp);
    if (!p?.turn_id || !Number.isFinite(at)) return;
    if (p.type === 'task_started') {
      current = {start:at, rows:[], first:0, boundary:at};
      turns.set(p.turn_id,current);
    }
    const turn = turns.get(p.turn_id);
    if (!turn) return;
    if (p.type === 'item_completed') {
      // Codex reports the first observed stream item separately from completion.
      // A tool-only request has no observable decode start.
      if (['Reasoning','AgentMessage'].includes(p.item?.type)) {
        const t = p.started_at_ms;
        if (t >= turn.boundary && t < p.completed_at_ms && !turn.first) turn.first = t;
      } else if (p.item?.type !== 'UserMessage' && p.completed_at_ms >= turn.boundary) {
        turn.boundary = p.completed_at_ms;
        turn.first = 0;
      }
    }
    if (event.type === 'token_usage_record') {
      const u = p.usage;
      if (!u || !p.response_id || seen.has(p.response_id)) return;
      seen.add(p.response_id);
      const {input_tokens:input,cached_input_tokens:cache,output_tokens:out} = u;
      if (![input,cache,out].every(n=>Number.isSafeInteger(n) && n>=0) || cache>input) return;
      turn.rows.push({responseId:p.response_id,source:'codex',modelKey:p.model,createdAtMs:turn.boundary,first:turn.first,end:at,
        inputTokens:input-cache,cacheReadTokens:cache,cacheCreationTokens:u.cache_write_input_tokens,
        outputTokens:out,thinkingTokens:u.reasoning_output_tokens || 0});
      turn.boundary = at;
      turn.first = 0;
    }
    if (p.type === 'task_complete' && Number.isFinite(p.time_to_first_token_ms) &&
        p.time_to_first_token_ms >= 0 && p.time_to_first_token_ms <= p.duration_ms) {
      turn.ttft = p.time_to_first_token_ms/1000;
    }
  }
  function requests(id,session,match) {
    const turn = turns.get(id);
    if (!turn) return [];
    const rows = turn.rows.map(({first,end,responseId,...r},i) => {
      const gateway=match?.(session,responseId,r);
      const duration = gateway ? gateway.ms/1000 : (end-r.createdAtMs)/1000;
      const native = gateway ? gateway.ttft/1000 : i===0 && turn.ttft<=duration ? turn.ttft : null;
      const observed = first && first >= r.createdAtMs && first < end ? (first-r.createdAtMs)/1000 : null;
      // Hidden reasoning can begin before the first visible content. Use this
      // earlier onset for speed only. The displayed TTFT remains the gateway's.
      const offset = gateway?.think > 0 && gateway.think < gateway.ttft
        ? gateway.think/1000 : native ?? observed;
      const measurement = duration >= MIN_SPEED_DURATION_SECONDS
        ? measureDecodeSpeed(duration,offset,r.outputTokens) : {timingReason:'short_timing'};
      const held = gateway?.flow>0 && gateway.flow*4 < gateway.ms-gateway.ttft;
      const rate=held ? null : measurement.totalTokPerSec ?? null;
      return {...r,createdAtMs:gateway?.start ?? r.createdAtMs,contextBreakdown:gateway?.parts,
        measurementVersion:MEASUREMENT_VERSION,isComplete:true,totalDurationSec:duration,
        nativeTtftSec:offset,reportedTtftSec:native,ttftSource:gateway?'magpie':native!=null?'native':'unavailable',
        speedBasis:'observed',decodeDurationSec:measurement.decodeDurationSec,
        totalTokPerSec:rate,speedReason:held?'held_burst':measurement.timingReason,
        speedSampleEligible:!!rate && r.outputTokens >= MIN_MEAN_OUTPUT_TOKENS};
    });
    return filterRelativeHeldBursts(rows).map(({reportedTtftSec,nativeTtftSec,...row})=>({
      ...row,nativeTtftSec:reportedTtftSec,decodeStartSec:nativeTtftSec,
    }));
  }
  return {read,requests};
}
