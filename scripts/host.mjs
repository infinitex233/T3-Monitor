// Resolve the local T3 build by structural roles. Ambiguity leaves the original client intact.
export function integrate(source) {
  function one(pattern, what) {
    const matches = [...source.matchAll(pattern)];
    if (matches.length !== 1) throw new Error('Unsupported T3 structure: '+what+' ('+matches.length+')');
    return matches[0];
  }
  const [footer,jsx] = one(/([\w$]+)\.jsxs\([`"]div[`"],\{"data-chat-composer-actions":[`"]right[`"]/g,'composer');
  const [,registry,details] = one(/([\w$]+)\.get\(([\w$]+)\.threadAtom\([\w$]+\)\)\?\.projection/g,'projection registry');
  const [,shells] = one(/\.get\(([\w$]+)\.threadShellAtom\([\w$]+\)\)\?\.title/g,'thread shells');
  const [,server] = one(/\.get\(([\w$]+)\.configValueAtom\([\w$]+\)\)\?\.shellThreadFamilies/g,'server');
  const [,query] = one(/\{data:[\w$]+\}=([\w$]+)\([\w$]+\),[\w$]+=[\w$]+\.parseChangeRequestUrl/g,'query');
  const [,env,id] = one(/\{environmentId:([\w$]+),threadId:([\w$]+),routeKind:[\w$]+,onDiffPanelOpen:/g,'route');
  const [,thread,projection] = one(/activeThread:([\w$]+),activeLatestRun:[\w$]+,latestUserMessageId:([\w$]+)\?\.messages\.findLast/g,'active thread');
  const [,embedded] = one(/null,pullRequestPanelTarget:[a-zA-Z0-9_$]+,threadPanelPresentation:[a-zA-Z0-9_$]+,isServerThread:[a-zA-Z0-9_$]+,embedded:([\w$]+),diffAvailable:[\w$]+,browserAvailable:/g,'embedded chat');
  const [,react,root] = one(/([\w$]+)\.useLayoutEffect\(\(\)=>\{if\(!([\w$]+)\)return;let [\w$]+=\(\)=>\{[\w$]+\(\2\.getBoundingClientRect\(\)\.height\)\};[\w$]+\(\);let [\w$]+=[\w$]+\?\2\.querySelector\(`\[data-chat-composer-stack=/g,'composer root');
  const marker = one(/runlessWorkStartedAt:[\w$]+\}\),([\w$]+)=[\w$]+\([\w$]+,[\w$]+,[\w$]+\),[\w$]+;/g,'context snapshot');
  const context=marker[1];
  const call = 'useMonitorForChat({root:'+embedded+'?null:'+root+',environmentId:'+env+
    ',threadId:'+id+',thread:'+thread+',projection:'+projection+',context:'+context+'});';
  const hook = 'import {useT3Monitor} from "../monitor/src/bridge.js";\n'+
    'function useMonitorForChat(snapshot){useT3Monitor('+[react,query,server].join(',')+
    ',{registry:'+registry+',details:'+details+',shells:'+shells+',...snapshot});}\n';
  return hook + source.replace(marker[0],()=>marker[0]+call)
    .replace(footer,()=>jsx+'.jsx("div",{"data-t3-monitor-slot":""}),'+footer);
}
