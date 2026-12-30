import { getGeminiElementSiblingCatalogKey, normalizeEffortToken,
  splitModelLabelAndEffort } from './model-name-normalization.mjs';

// Only explicit tiers may leave the provider reader. Never copy arbitrary options.
export function effortTier(value) {
  const tier = typeof value === 'string' ? normalizeEffortToken(value) : '';
  if (tier === 'extra-low') return 'xlow';
  return /^(?:minimal|xlow|low|medium|high|xhigh|max)$/.test(tier) ? tier : '';
}

// Preserve unrecognized namespaces, model variants, release dates and preview tags.
// These names are for grouping and display only. Pricing uses the original ID.
export function modelParts(model) {
  const raw = String(model || '').trim() || '—';
  let id = raw.replace(/^(?:auto\/|(?:codex|openai)\/(?=gpt-)|(?:google|antigravity)\/(?=gemini-)|anthropic\/(?=claude-))/i, '');
  if (!/^(?:gpt-\d|gemini-(?!.*orchestrator)|claude-(?:opus|sonnet|haiku|fable|mythos)-)/i.test(id)
      || id.includes('/')) return { name:raw };
  id = id.toLowerCase();
  // "codex-max" is a model, not a reasoning setting.
  const suffix = !id.endsWith('-codex-max') &&
    id.match(/[- ](extra[- ](?:high|low)|minimal|xlow|low|medium|high|xhigh|max)$/);
  const effort = suffix ? effortTier(suffix[1]) : '';
  if (effort) id = id.slice(0, -suffix[0].length);
  if (id.startsWith('gemini-4-')) id = getGeminiElementSiblingCatalogKey(id) || id;
  const name = id.replace(/^(claude-[a-z]+-\d+)-(\d{1,2})(?=-|$)/, '$1.$2');
  return { name, short:name.slice(name.indexOf('-') + 1), effort };
}

export function runEffort(selection) {
  const options = selection?.options;
  if (!Array.isArray(options)) return '';
  for (const option of options) {
    if (['reasoningEffort','reasoning_effort','effort','thought_level','thinkingLevel'].includes(option?.id)) {
      const value = effortTier(option.value);
      if (value) return value;
    }
  }
  return '';
}

// Preserve the provider's price lookup and the original route independently.
// Native responses sometimes omit the route recorded by the matching T3 run.
export function requestNames(identity, native, model, selectedModel, selectedEffort) {
  const {modelLabel,modelUpstream:raw} = identity;
  const parts = modelParts(raw);
  const sameRun = selectedModel && parts.name === modelParts(selectedModel).name;
  let modelUpstream = raw;
  if (!String(raw).includes('/')) {
    if (typeof model === 'string' && model.includes('/') && modelParts(model).name === parts.name)
      modelUpstream = model;
    else if (sameRun && String(selectedModel).includes('/')) modelUpstream = selectedModel;
  }
  const effort = effortTier(native?.effort) || parts.effort ||
    effortTier(splitModelLabelAndEffort(modelLabel).effort) || (sameRun && selectedEffort);
  const short = parts.short || identity.modelShort;
  const modelShort = effort && (parts.short || !/[- ](?:x?high|medium|x?low|minimal|max)$/i.test(short))
    ? short+' '+effort : short;
  return {modelLabel,modelShort,modelUpstream,
    modelSummary:{modelShort:short,modelLabel:parts.name,modelUpstream,isModelSummary:true}};
}
