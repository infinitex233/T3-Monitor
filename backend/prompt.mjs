import { estimateUtf8Tokens } from '../trajectory-metrics.mjs';

// Only retain per-channel counts. Input is the history BEFORE the current
// response. Commit model items after taking its usage snapshot.
const weight=v=>estimateUtf8Tokens(typeof v==='string'?v:JSON.stringify(v));
function add(counts,k,n) {
  if(n>0) counts[k]=(counts[k]||0)+n;
}
function message(counts,p) {
  if (!p || typeof p!=='object') return;
  if (p.type==='message') {
    for(const part of Array.isArray(p.content)?p.content:[{text:p.content}]) {
      const text=part?.text || '';
      if (part?.type==='input_image' || part?.type==='input_file') {
        // Do not tokenize base64. Unpriced image patches remain unclassified.
        add(counts,'files',weight(part?.file_name));continue;
      }
      if(typeof text!=='string') continue;
      const channel=/^(?:<skills_instructions>|<skill>|# Skills\b)/i.test(text)?'skills':
        /^(?:# AGENTS\.md|<user_instructions>)/i.test(text)?'userRules':
        /^<(?:memory|memory_context)>/i.test(text)?'memory':
        /^<(?:file|attachment)\b/i.test(text)?'files':
        /^<tools>/i.test(text)?'systemTools':
        /^<(?:environment_context|permissions|command_sessions|apps_instructions)\b/.test(text)?'systemPrompt':
        p.role==='developer'||p.role==='system'?'systemPrompt':
        p.role==='user'?'userInput':'chat';
      add(counts,channel,weight(text)+3);
    }
  } else if (p.type?.endsWith('_output')) {
    if(Array.isArray(p.output)) {
      for (const item of p.output) add(counts,'toolResults',weight(item?.text));
    } else add(counts,'toolResults',weight(p.output));
  } else if (p.type==='reasoning') {
    add(counts,'chat',weight(p.summary?.map?.(s=>s.text).join('')));
  } else if (p.type==='compaction') add(counts,'checkpoint',weight(p.summary));
  else if (p.type?.endsWith('_call')) add(counts,'chat',weight(p.input??p.arguments??p.action)+4);
}

export function promptHistory() {
  let base=0,history={},pending={},tools={};
  function observe(type,p) {
    if(type==='session_meta') base=weight(p.base_instructions?.text??p.base_instructions);
    if(type==='world_state' && p.state?.tools) {
      tools={};
      for(const [name,spec] of Object.entries(p.state.tools)) {
        add(tools,name.startsWith('mcp__')?'mcpTools':'systemTools',weight(name)+weight(spec));
      }
    }
    if(type==='compacted') {
      history={};pending={};
      if(Array.isArray(p.replacement_history)) {
        for(const item of p.replacement_history) message(history,item);
      } else add(history,'checkpoint',weight(p.message));
    }
    if(type==='response_item') {
      const model=p.role==='assistant'||p.type==='reasoning'||p.type?.endsWith('_call');
      message(model?pending:history,p);
    }
    if(type==='event_msg' && ['turn_aborted','task_started'].includes(p.type)) pending={};
  }
  function snapshot(input) {
    const counts={...history};
    add(counts,'systemPrompt',base);
    for(const [key,n] of Object.entries(tools)) add(counts,key,n);
    for(const [key,n] of Object.entries(pending)) add(history,key,n);
    pending={};
    const known=Object.values(counts).reduce((a,b)=>a+b,0);
    if(!known || !input) return;
    // Scale overestimates down only. Never attribute missing upstream context
    // to a known category. Cumulative rounding conserves the exact total.
    const result={};
    let sum=0,assigned=0;
    for (const [key,n] of Object.entries(counts)) {
      sum+=n;
      const target=known<=input?sum:Math.round(sum*input/known);
      if (target>assigned) result[key+'Tokens']=target-assigned;
      assigned=target;
    }
    if(assigned<input) result.unclassifiedTokens=input-assigned;
    return result;
  }
  return {observe,snapshot};
}
