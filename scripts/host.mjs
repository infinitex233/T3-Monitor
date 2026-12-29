// Adapter for T3 Code 946f06c6b57d. Never guess the names of minified bindings.
import { createHash } from 'node:crypto';

export const hostVersion = '0.1.19-nightly.20261229.6965';
export const chatAsset = 'assets/ChatView-DOehG7zv.js';
const sha256 = '1c0acf094554a2e74dcdcce3733fbeaecbebc06c80c76154f105872bce6db2a1';

export function integrate(source) {
  if (createHash('sha256').update(source).digest('hex') !== sha256) {
    throw new Error('Unsupported T3 ChatView. Expected ' + hostVersion);
  }
  function before(marker, addition) {
    if (!source.includes(marker) || source.indexOf(marker) !== source.lastIndexOf(marker)) {
      throw new Error('T3 integration point changed: ' + marker);
    }
    source = source.replace(marker, () => addition + marker);
  }
  // ChatComposer.tsx: insert into the footer controls row, between attachments and model controls.
  const footerSlot = 'children:Q.jsxs(Q.Fragment,{children:[Q.jsx("div",{"data-t3-monitor-slot":""}),g4]})';
  if (source.split('children:g4}),').length !== 2) throw new Error('T3 footer integration point changed');
  source = source.replace('children:g4}),', footerSlot + '}),');
  // ChatView.tsx: unconditional hook after deriveLatestContextWindowSnapshot.
  // ho=local composer overlay, x=embedded chat, J=projection, Es=active thread.
  before('let cC=rg.some(sC),fC=', 'useMonitorForChat({root:x?null:ho,environmentId:l,threadId:u,thread:Es,projection:J,context:g1});');
  // Resolve module imports outside the compiler-generated chat function's local scope.
  return `import {useT3Monitor} from "../monitor/src/host.js";
function useMonitorForChat(snapshot) {
  useT3Monitor(Z,g3,lf,{registry:tt,details:ox,shells:fw,...snapshot});
}
` + source;
}
