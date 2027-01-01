// Only project timing, counters and model identity. Never persist messages or tool arguments.
import { buildSlimStepFromAccounting } from './trajectory-sqlite-ledger.mjs';
import { promptHistory } from './prompt.mjs';
import { previousTiming } from './measurements.mjs';
import { effortTier, modelParts } from '../shared/model-identity.mjs';
import { extractModelSteps, extractContextBreakdown, MEASUREMENT_VERSION, MIN_MEAN_OUTPUT_TOKENS, MIN_SPEED_DURATION_SECONDS,
  measureDecodeSpeed, filterRelativeHeldBursts } from '../trajectory-metrics.mjs';

// AGY may backfill a previous generator's breakdown onto the final step.
// Only a directly linked generator can support a partial host window.
export function agyRequests(steps, generators=[]) {
  const byStep=new Map();
  for (const g of generators) if (g?.chatModel)
    for (const index of g.stepIndices || []) byStep.set(Number(index),g.chatModel);
  for (const [index,step] of steps.entries()) {
    const m=step?.metadata;
    const inline=m?.generatorMetadata?.find?.(g=>g?.chatModel);
    if (inline) byStep.set(Number(m.sourceTrajectoryStepInfo?.stepIndex ?? index),inline.chatModel);
  }
  return extractModelSteps(steps,generators).map(step=>{
    const row=agyRequest(step,step);
    if (!row.contextBreakdown || row.isCompactionStep || !row.isComplete) return row;
    const chat=byStep.get(Number(step.stepIndex));
    if (chat?.usage && ['inputTokens','cacheReadTokens','outputTokens'].every(k=>chat.usage[k]===row[k]) &&
        extractContextBreakdown(chat)?.totalTokens===row.contextBreakdown.totalTokens)
      row.contextMatched=true;
    return row;
  });
}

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
    contextMatched:detail.contextMatched===true || undefined,
    limitTokens:detail?.maxContextBudgetTokens || detail?.reportedContextLimitTokens, createdAtMs, modelKey, responseModel, apiProvider, modelDisplayName,
    inputTokens, cacheReadTokens, outputTokens, thinkingTokens, totalDurationSec, totalTokPerSec,
    nativeTtftSec, speedSampleEligible, speedReason, isComplete, isCompactionStep, isImageGenStep, measurementVersion };
}

export function codexReader() {
  const turns = new Map(), seen = new Set();
  const prompt=promptHistory();
  let current;
  const limit=n=>Number.isSafeInteger(n) && n>0 ? n : undefined;
  function read(line) {
    if (!/turn_context|token_usage_record|token_count|task_started|item_completed|task_complete|turn_aborted|thread_rolled_back|session_meta|world_state|response_item|compacted/.test(line.slice(0,180))) return;
    let event;
    try { event = JSON.parse(line); } catch { return; }
    const {payload:p} = event;
    const at = Date.parse(event.timestamp);
    if (p) prompt.observe(event.type,p);
    if (event.type==='compacted') {
      const owner=turns.get(p?.turn_id ?? current);
      const last=owner?.rows.at(-1);
      if (last) last.contextReset=true;
      else if (owner && !owner.resetPrevious) {
        // A new turn can compact before it produces its first response.
        // Remember who invalidated the previous row so rollback can undo it.
        const ordered=[...turns.values()];
        const prev=ordered.slice(0,ordered.indexOf(owner)).findLast(t=>t.rows.length)?.rows.at(-1);
        if (prev && !prev.contextReset) {
          prev.contextReset=true;
          owner.resetPrevious=prev;
        }
      }
    }
    // token_count can omit the turn ID. Only annotate the matching response,
    // never create an extra billed request from cumulative usage.
    if (event.type==='event_msg' && p?.type==='token_count') {
      const last=turns.get(p.turn_id ?? current)?.rows.at(-1);
      const u=p.info?.last_token_usage, max=limit(p.info?.model_context_window);
      if (last && max && u?.input_tokens===last.inputTokens+last.cacheReadTokens &&
          u.cached_input_tokens===last.cacheReadTokens && u.output_tokens===last.outputTokens)
        last.limitTokens=max;
      return;
    }
    if (event.type==='event_msg' && p?.type==='thread_rolled_back') {
      current=undefined;
      const n=p.num_turns;
      if (Number.isSafeInteger(n) && n>0) {
        for (const id of [...turns.keys()].slice(-n)) {
          const prior=turns.get(id).resetPrevious;
          if (prior) delete prior.contextReset;
          turns.delete(id);
        }
      } else turns.clear();
      return;
    }
    if (!p?.turn_id || !Number.isFinite(at)) return;
    if (p.type === 'task_started') {
      current=p.turn_id;
      turns.set(current,{rows:[],first:0,boundary:at,previousEnd:at,limitTokens:limit(p.model_context_window)});
    }
    const turn = turns.get(p.turn_id);
    if (!turn) return;
    if (event.type === 'turn_context') {
      turn.model = p.model && modelParts(p.model).name;
      turn.effort = effortTier(p.effort ?? p.reasoning_effort);
      return;
    }
    if (p.type === 'item_completed') {
      // Codex reports the first observed stream item separately from completion.
      // A tool-only request has no observable decode start.
      if (['Reasoning','AgentMessage'].includes(p.item?.type)) {
        const t = p.started_at_ms;
        if (t >= turn.boundary && t < p.completed_at_ms && !turn.first) {
          turn.first=t;
          turn.visible=p.item.type==='AgentMessage';
        }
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
        effort:effortTier(p.effort ?? p.reasoning_effort) ||
          (turn.effort && turn.model === modelParts(p.model).name ? turn.effort : undefined),
        earliest:turn.previousEnd,visible:turn.visible,
        contextBreakdown:prompt.snapshot(input),limitTokens:turn.limitTokens,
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
  // Resolve the entire session together. A single observation must never be
  // assigned to two nearby responses with the same token counters.
  function matchSession(session,match) {
    const results=new Map(),owners=new Map();
    for (const turn of turns.values()) for (const row of turn.rows) {
      const candidate=match?.(session,row);
      if (!candidate) continue;
      results.set(row,candidate);
      for (const key of candidate.ids ?? (candidate.id==null ? [] : [candidate.id])) {
        const other=owners.get(key);
        if (other) {
          results.set(other,{ambiguous:true});
          results.set(row,{ambiguous:true});
        }
        owners.set(key,row);
      }
    }
    return results;
  }
  function requests(id,session,match,previous=[],matches=matchSession(session,match)) {
    const turn = turns.get(id);
    if (!turn) return [];
    const rows = turn.rows.map((row,i) => {
      const {first,end,earliest,visible,...r}=row;
      const found=matches.get(row);
      const timing=found?.ambiguous ? null : found ?? previousTiming(previous[i],row);
      const duration = timing ? timing.ms/1000 : (end-r.createdAtMs)/1000;
      const native = timing?.ttft>0 ? timing.ttft/1000 :
        !found && !timing && i===0 && turn.ttft<=duration ? turn.ttft : null;
      const observed = first && first >= r.createdAtMs && first < end ? (first-r.createdAtMs)/1000 : null;
      // Hidden reasoning can begin before the first visible content. Use this
      // earlier onset for speed only. Never count hidden reasoning as visible text.
      const think=timing?.think>0 ? timing.think/1000 : null;
      const reasoning=timing ? think : (visible ? null : observed);
      let offset=native ?? (timing ? null : observed);
      if (reasoning!=null && (offset==null || reasoning<offset)) offset=reasoning;
      if (found?.ambiguous) offset=null;
      const visibleOnly=timing ? !think : observed!=null && visible;
      const decodeTokens=timing?.decodeTokens ?? (visibleOnly && r.thinkingTokens>0
        ? Math.max(0,r.outputTokens-r.thinkingTokens) : r.outputTokens);
      const measurement = duration >= MIN_SPEED_DURATION_SECONDS && decodeTokens>0
        ? measureDecodeSpeed(duration,offset,decodeTokens) : {timingReason:'short_timing'};
      const held = timing?.held || (timing?.flow>0 && timing.flow*4 < timing.ms-timing.ttft);
      const rate=held ? null : measurement.totalTokPerSec ?? null;
      return {...r,usageCreatedAtMs:r.createdAtMs,usageEndAtMs:end,createdAtMs:timing?.start ?? r.createdAtMs,decodeTokens,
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
  return {read,requests,matchSession,turnIds:()=>[...turns.keys()]};
}
