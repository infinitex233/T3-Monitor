// Vendor the same GPL-3.0 backend used by AGY. Keep a standalone checkout buildable.
import fs from 'node:fs';
import path from 'node:path';
const repo = path.resolve(process.argv[2] || '../AGY-Monitor');
const panel = path.join(repo, 'sidecars/panel');
for (const file of ['trajectory-metrics.mjs','backend/model-pricing.mjs',
  'backend/trajectory-sqlite-ledger.mjs','backend/http-helpers.mjs','backend/sqlite-client.mjs',
  'shared/model-name-normalization.mjs','shared/telemetry-display-rules.mjs','shared/prompt-clean.mjs']) {
  let source = fs.readFileSync(path.join(panel,file),'utf8').replaceAll('\r\n','\n');
  if (file === 'trajectory-metrics.mjs') source += '\n// T3 adapter uses the same request checks with native provider records.\nexport { measureDecodeSpeed, filterRelativeHeldBursts };\n';
  fs.writeFileSync(file,source);
}
const catalog = JSON.parse(fs.readFileSync(path.join(repo,'pricing-catalog.json')));
fs.writeFileSync('backend/pricing-catalog.mjs', '// AGY Monitor GPL-3.0 catalog ' + catalog.catalogVersion +
  '\nexport const MODEL_PRICING = Object.assign(Object.create(null), ' + JSON.stringify(catalog.pricing,null,2) +
  ');\nexport const PLACEHOLDER_MAP = Object.assign(Object.create(null), ' + JSON.stringify(catalog.placeholders,null,2) + ');\n');
