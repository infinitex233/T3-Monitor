// Only project timing, counters and model identity. Never persist messages or tool arguments.
import { buildSlimStepFromAccounting } from './trajectory-sqlite-ledger.mjs';
import { promptHistory } from './prompt.mjs';
import { previousTiming } from './measurements.mjs';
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
  const prompt=promptHistory();
  function read(line) {
    if (!/token_usage_record|task_started|item_completed|task_complete|turn_aborted|session_meta|world_state|response_item|compacted/.test(line.slice(0,180))) return;
    let event;
    try { event = JSON.parse(line); } catch { return; }
    const {payload:p} = event;
    const at = Date.parse(event.timestamp);
    if (p) prompt.observe(event.type,p);
    if (!p?.turn_id || !Number.isFinite(at)) return;
    if (p.type === 'task_started') {
      turns.set(p.turn_id,{rows:[],first:0,boundary:at,previousEnd:at});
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
      // A file edit can finish before the corresponding usage record arrives.
      // Tool completion bounds the fallback timer, never the actual API start.
      turn.rows.push({source:'codex',modelKey:p.model,createdAtMs:turn.boundary,first:turn.first,end:at,
        earliest:turn.previousEnd,
        contextBreakdown:prompt.snapshot(input),
        inputTokens:input-cache,cacheReadTokens:cache,cacheCreationTokens:u.cache_write_input_tokens,
        outputTokens:out,thinkingTokens:u.reasoning_output_tokens || 0});
      turn.previousEnd=turn.boundary=at;
      turn.first = 0;
    }
    if (p.type === 'task_complete' && Number.isFinite(p.time_to_first_token_ms) &&
        p.time_to_first_token_ms >= 0 && p.time_to_first_token_ms <= p.duration_ms) {
      turn.ttft = p.time_to_first_token_ms/1000;
    }
  }
  function requests(id,session,match,previous=[]) {
    const turn = turns.get(id);
    if (!turn) return [];
    const rows = turn.rows.map((row,i) => {
      const {first,end,earliest,...r}=row;
      const timing=match?.(session,row) ?? previousTiming(previous[i],row);
      const duration = timing ? timing.ms/1000 : (end-r.createdAtMs)/1000;
      const native = timing?.ttft>0 ? timing.ttft/1000 :
        !timing && i===0 && turn.ttft<=duration ? turn.ttft : null;
      const observed = first && first >= r.createdAtMs && first < end ? (first-r.createdAtMs)/1000 : null;
      // Hidden reasoning can begin before the first visible content. Use this
      // earlier onset for speed only. Never count hidden reasoning as visible text.
      const think=timing?.think>0 ? timing.think/1000 : null;
      const offset=timing ? Math.min(native??Infinity,think??Infinity) : native??observed;
      const decodeTokens=timing?.source==='otel' && !think && r.thinkingTokens>0
        ? Math.max(0,r.outputTokens-r.thinkingTokens) : r.outputTokens;
      const measurement = duration >= MIN_SPEED_DURATION_SECONDS && decodeTokens>0
        ? measureDecodeSpeed(duration,offset,decodeTokens) : {timingReason:'short_timing'};
      const held = timing?.held || (timing?.flow>0 && timing.flow*4 < timing.ms-timing.ttft);
      const rate=held ? null : measurement.totalTokPerSec ?? null;
      return {...r,createdAtMs:timing?.start ?? r.createdAtMs,decodeTokens,
        measurementVersion:MEASUREMENT_VERSION,isComplete:true,totalDurationSec:duration,
        nativeTtftSec:offset,reportedTtftSec:native,ttftSource:native==null?'unavailable':timing?.source??'native',
        speedBasis:'observed',decodeDurationSec:measurement.decodeDurationSec,
        totalTokPerSec:rate,speedReason:held?'held_burst':measurement.timingReason,
        speedSampleEligible:!!rate && decodeTokens >= MIN_MEAN_OUTPUT_TOKENS};
    });
    return filterRelativeHeldBursts(rows).map(({reportedTtftSec,nativeTtftSec,...row})=>({
      ...row,nativeTtftSec:reportedTtftSec,decodeStartSec:nativeTtftSec,
    }));
  }
  return {read,requests};
}
