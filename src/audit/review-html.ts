// Dynamic repository data is read only from the escaped report island.
export const reviewView = {
  styles: `
#identity code{padding:3px 16px 8px}
#priorities{display:grid;grid-template-columns:minmax(0,1.8fr) minmax(285px,1fr);align-items:start;gap:24px;margin-bottom:26px}
#priorities h2{margin:0 0 6px}
#priorities summary b{margin-left:6px}
#priorities .lead{display:block;margin-left:19px;font-size:14px;color:#27584d}
#priorities aside{background:#fff;border:1px solid #d7ddd6;border-radius:10px;padding:15px;overflow-wrap:anywhere}
#priorities th,#priorities td{padding:6px 4px;white-space:normal;font-size:13px}
#priorities .num{color:#fff;background:#175848;display:inline-block;font:bold 13px monospace;border-radius:5px;padding:3px 7px}
#priorities button{font-size:13px;padding:5px 10px}
#priorities .side{background:#fbf1e1;padding:8px 14px;border-radius:6px;color:#7b481a}
#context>details{margin:8px}
@media(max-width:850px){#priorities{grid-template-columns:1fr}}
`,
  panel: `<section id="priorities"><div><h2>Review priorities</h2><p class="muted" id="selectedCount"></p>
<h3>Potential test weakening</h3><div id="shortlist"></div><div id="safeguards"></div><details id="context"><summary></summary></details></div>
<aside id="change"><h2>Period comparison</h2></aside></section>`,
  script: `
{
 const w=report.review;
 const coverage=w.threadCoverage;
 if(coverage)add(el('shortlist'),'p','Unresolved discussions at '+coverage.capturedAt+' · '+coverage.complete+'/'+coverage.eligible+' eligible commits fully checked · '+coverage.partial+' partial · '+coverage.unavailable+' unavailable · '+coverage.unmatched+' unmatched · '+coverage.observed+' threads inspected. Links match the merge commit and file. Thread state can change after merge.','muted');
 el('selectedCount').textContent=w.ranked.length+' potential test weakenings selected from '+num(w.eligible.length)+' commits with '+(w.declarations?'undeclared ':'')+'open blockers. Same-package weakening comes first and policy cleanups come last. Score ties favor net assertion loss, then widened matcher groups, then the later landing.';
 if(w.exclusions)add(el('shortlist'),'p',w.exclusions.notice,'side');
 if(w.filterNotice)add(el('shortlist'),'p',w.filterNotice,'side');
 if(w.declarations){
   add(el('shortlist'),'p',w.declarations.notice,'side');
   if(w.declarations.applied.length){
     const details=add(el('shortlist'),'details','');
     add(details,'summary','Intentional losses · '+num(w.declarations.applied.length));
     onExpand(details,()=>{
       for(const row of w.declarations.applied){
         const info=add(details,'article','');
         link(info,'Commit '+short(row.commit),'commit/'+row.commit);
         add(info,'p',row.kind+' · '+row.test+' · '+row.path+(row.line?':'+row.line+' (parent)':''));
         add(info,'code',row.edit);
         add(info,'p',row.reviewer+' · '+row.reason);
       }
     });
   }
 }
 if(!w.ranked.length)add(el('shortlist'),'p',w.netLossOnly?'No direct signals match the net-loss filter.':'No direct evidence of test weakening in this period.');
 el('context').firstElementChild.textContent='Contextual review · '+num(w.contextual.length);
 el('context').hidden=!w.contextual.length;
 function item(r,i,container){
  const d=add(container,'details',''),title=add(d,'summary','');
  if(!r.contextual)add(title,'span',String(i+1).padStart(2,'0'),'num');
  add(title,'b',r.subject||'(untitled)');
  const m=add(title,'span','','meta');
  add(m,'code',short(r.commit));
  if(!r.contextual){
   add(m,'span',r.score+' points','tag');
   if(r.coChange.length)add(m,'span','Production change in same area · '+r.coChange.join(' · '),'tag');
   if(r.imports?.length)add(m,'span','Direct import · '+[...new Set(r.imports.map(x=>x.path))].join(' · '),'tag');
   if(r.policyCleanup)add(m,'span','Policy cleanup · '+r.policyCleanup,'tag');
   add(m,'span','Verified net assertion loss '+num(r.assertionLoss)+' · widened matcher groups '+num(r.widened));
  }
  add(m,'span',r.areas.join(' · '));
  add(title,'span',r.contextual?r.notes.join(' '):r.evidence[0].why,'lead');
  onExpand(d,()=>showReview(d,r));
 }
 function showReview(d,r){
  const info=add(d,'article','');
  link(info,'Commit '+short(r.commit),'commit/'+r.commit);
  if(!r.contextual)add(info,'p',r.reason,'muted');
  add(info,'p',['tests','assertions','disabled'].map(k=>k+' '+num(r.before[k])+' → '+num(r.after[k])).join(' · '));
  let losses=0,more,summary;
  for(const e of r.evidence){
    const extra=(e.kind==='assertion-removed'||e.kind==='test-deletion')&&++losses>3;
    if(extra&&!more){more=add(d,'details','');summary=add(more,'summary','');}
    const line=add(extra?more:d,'article','');
    add(line,'span',e.kind+' · '+e.status,'tag hot');
    add(line,'b',e.test==='<file>'?'':' '+e.test);
    const label=e.path+(e.line?':'+e.line:'');
    const path=add(line,'p','');
    if(e.ref)link(path,label,'blob/'+e.ref+'/'+e.path.split('/').map(encodeURIComponent).join('/')+(e.line?'#L'+e.line:''));
    else path.textContent=label;
    if(e.ref&&e.ref!==r.commit)add(path,'span',' · parent '+short(e.ref),'muted');
    add(line,'p',e.confidence+' · '+(e.subject?e.subject+' · ':'')+e.reason,'muted');
    for(const a of e.assertions||[])add(line,'p','assertion-removed · '+a.confidence+(a.subject?' · '+a.subject:'')+(a.line?' · line '+a.line:'')+' · '+a.reason,'muted');
    if(e.findings.length>1)add(line,'small',e.findings.length+' grouped findings');
    for(const t of e.discussions||[])link(add(line,'p',''),'Unresolved discussion on PR #'+t.pr+(t.outdated?' (outdated)':''),'pull/'+t.pr+'#discussion_r'+t.comment);
  }
  if(summary)summary.textContent=num(losses-3)+' more loss groups';
  add(add(d,'article',''),'button','Inspect all findings').onclick=()=>{
    reset();el('search').value=r.commit;render();el('history').scrollIntoView();
  };
 }
 w.ranked.forEach((r,i)=>item(r,i,el('shortlist')));
 const safeguards=w.safeguards??[];
 if(safeguards.length){
  const box=el('safeguards');
  add(box,'h3','Safeguard changes · '+num(safeguards.length));
  safeguards.slice(0,w.top).forEach((r,i)=>item(r,i,box));
  if(safeguards.length>w.top){
   const more=add(box,'details','');
   add(more,'summary',num(safeguards.length-w.top)+' more safeguard changes');
   onExpand(more,()=>safeguards.slice(w.top).forEach((r,i)=>item(r,i+w.top,more)));
  }
 }
 onExpand(el('context'),()=>w.contextual.forEach((r,i)=>item(r,i,el('context'))));
 const root=el('change');
 add(root,'p',w.comparison,'muted');
 if(w.warning)add(root,'p',w.warning,'side');
 const table=add(root,'table','');
 const head=add(add(table,'thead',''),'tr','');
 for(const label of ['Measure','Prior','Current'])add(head,'th',label);
 const body=add(table,'tbody','');
 for(const row of report.trends){
   const tr=add(body,'tr','');
   add(tr,'th',row.label);
   const fmt=n=>n===null?'—':row.label.startsWith('Net ')?signed(n):num(n);
   add(tr,'td',fmt(row.prior));add(tr,'td',fmt(row.current));
 }
 for(const p of [w.current,w.previous])if(p){
   add(root,'p',(p===w.current?'Current':'Prior')+' · '+(p.base?short(p.base):'empty')+' → '+(p.head?short(p.head):'empty')+' · '+date(p.from)+' – '+date(p.to)+' UTC','muted');
   if(p.excludedCommits!==undefined)add(root,'p','Excluded '+num(p.excludedCommits)+' commits and '+num(p.excludedPaths)+' path changes','muted');
   if(p.partial||p.gaps)add(root,'p',[p.partial?'Partial coverage':'',p.gaps?'Timestamp gaps':''].filter(Boolean).join(' · '),'side');
 }
}
`,
};
