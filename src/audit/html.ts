import { factoryView } from "./factory-html.js";
import { flowView } from "./flow-html.js";
import { trendRows } from "./review.js";
import { reviewView } from "./review-html.js";
import { outcomeView } from "./outcome-html.js";
import type { AuditReport } from "./report.js";

// The report travels as a single offline file. Repository strings are untrusted:
// encode the data island separately and render dynamic text with textContent.
export function htmlReport(
  report: AuditReport,
  github: string | undefined = report.review?.threadCoverage?.repository,
  hostname = report.outcomes?.github?.hostname ?? report.review?.threadCoverage?.hostname,
) {
  const data = JSON.stringify({
    ...report,
    flow: report.flow && {
      survivalStatus: report.flow.survivalStatus,
      overall: report.flow.overall,
      weekly: report.flow.weekly,
      coverage: report.flow.coverage,
    },
    github,
    hostname,
    trends: report.review && trendRows(report.review),
  }).replaceAll("<", "\\u003c");
  const weekly = report.review && reviewView;
  const comparison = report.factories && factoryView;
  const outcomes = report.outcomes && outcomeView;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Unslop · Evidence audit</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f6f6f1;color:#202e2c;font:15px/1.5 system-ui,sans-serif}
main{max-width:1120px;margin:auto;padding:38px 26px 60px}
header{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #c9d1c9;padding-bottom:12px;gap:12px;flex-wrap:wrap}
header strong{color:#145a4e;font:700 15px monospace;letter-spacing:.1em}
h1{font-size:clamp(30px,5vw,50px);letter-spacing:-.05em;margin:22px 0 0;line-height:1.2}
h2{font-size:20px;letter-spacing:-.025em}
p{margin:8px 0}small,.muted{color:#536361;font-size:13px}
code{font-size:13px;overflow-wrap:anywhere}
section{margin-top:28px}
#stats{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid #d7ddd6;background:white;border-radius:12px;overflow:hidden}
#stats button{padding:18px;text-align:left;border:0;border-radius:0;background:white;color:#334a45;line-height:1.4}
#stats button+button{border-left:1px solid #e1e6e0}
#stats strong{display:block;font-size:33px;letter-spacing:-.04em}
#stats button[aria-pressed=true]{background:#174f43;color:white}
#stats button:hover{box-shadow:inset 0 -4px #61b8a6}
button,input,select{border:1px solid #bccac4;border-radius:6px;color:inherit;font:inherit;background:white;padding:8px 11px;min-width:0}
button,summary,select{cursor:pointer}
button:hover{background:#edf3ef}
button:disabled{opacity:.48;cursor:default}
:focus-visible{outline:3px solid #c97b24;outline-offset:-3px}
.filters,nav,.row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.filters label{display:grid;gap:4px;font-size:13px}
.filters label:first-child{flex:1;min-width:200px}
.filters{align-items:end}
nav{justify-content:space-between;margin:18px 0 10px;font-size:13px}
details{border:1px solid #dce1db;background:white;border-radius:8px;margin:6px 0;overflow-wrap:anywhere}
summary{padding:13px 16px}
summary:hover{background:#f0f4ef}
summary b{font-weight:600}
.meta{display:flex;gap:6px 14px;flex-wrap:wrap;align-items:center;padding-left:19px;font-size:13px;color:#536361;margin-top:6px}
.tag{padding:2px 8px;border-radius:4px;background:#e8eeea;font-size:12px;font-weight:600}
.hot{background:#fbe6de;color:#9c341b}.done{background:#d6f0e6;color:#0d5b4a}
article{padding:12px 18px 14px 34px;border-top:1px solid #e6e9e6}
article p{margin:4px 0}
.loss{border-left:3px solid #97b6a9}
.loss summary{padding:9px 12px;color:#175848;font-weight:600}
.loss article{padding:10px 12px}
#notice,#shallow{border-left:3px solid #b46b31;padding:5px 11px;background:#fff4df}
#footer{margin-top:22px}
a{color:#076352;text-underline-offset:3px}
#timeline{background:#fff;border:1px solid #d7ddd6;border-radius:10px;padding:14px 18px}
#bars{display:flex;gap:6px;height:86px;margin:8px 0}
#bars button{flex:1;display:flex;justify-content:flex-end;flex-direction:column;border:0;border-bottom:1px solid #d7ddd6;background:#f6f8f6;padding:0;overflow:hidden;border-radius:3px}
#bars button[aria-pressed=true],#bars button:hover{outline:2px solid #166755}
#bars span{background:#8bb5aa;display:block;width:100%}
#bars .blocked{background:#c85f34}
.ends{display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap}
#timeline[hidden]{display:none}
#rules{margin-top:14px}
.scroller{overflow:auto;padding:0 16px 12px}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;font-size:14px;white-space:nowrap}
th,td{padding:7px 10px;text-align:right;border-top:1px solid #e6e9e6}
th:first-child,td:first-child,td:nth-child(2),th:nth-child(2){text-align:left}
td button{padding:3px 6px;color:#076352;text-decoration:underline;text-underline-offset:3px;border:0}
@media(max-width:700px){main{padding:20px 14px}#stats{grid-template-columns:1fr 1fr}#stats button{padding:12px}.filters label{width:100%}article{padding:12px}summary{padding:12px}}
${comparison?.styles ?? ""}
${outcomes?.styles ?? ""}
${weekly?.styles ?? ""}
${report.flow ? flowView.styles : ""}
</style></head>
<body><main>
<header><strong>UNSLOP / HISTORY</strong><code id="head"></code></header>
<h1>${weekly ? "Weekly evidence review" : "Evidence audit"}</h1>
<p id="range"></p><p class="muted" id="volume"></p>
<p id="grouping" hidden></p>
<details id="identity"><summary>Revisions and settings</summary></details>
<details id="test-claims" hidden><summary>Test addition claims</summary></details>
${report.flow ? flowView.panel : ""}
${weekly?.panel ?? ""}
<section id="stats" aria-label="Quick filters"></section>
<p class="muted" id="summary"></p>
<p class="muted">A blocker is a signal for review. Resolved means the signal disappeared on a later comparison with its original parent. Moves and renames are events. Unknown means a skip or a changed test identity interrupted tracking.</p>
<p id="notice" hidden></p>
<p id="shallow" hidden></p>
<section id="net" hidden>
<h2>Net change in test evidence</h2>
<p class="muted" id="bounds"></p>
<div id="netCounts"></div>
</section>
<section id="timeline" hidden>
<div class="ends"><b>Commits over time</b><small><span style="color:#ab451d">■ With blockers</span> &nbsp; <span style="color:#196353">■ Other commits</span></small></div>
<div id="bars" aria-label="Filter by time interval"></div>
<div class="ends muted"><span id="first"></span><span id="last"></span></div>
<div id="interval" class="muted" aria-live="polite"></div>
</section>
${outcomes?.panel ?? ""}
${comparison?.panel ?? ""}
<details id="calibration">
<summary><b>Historical blocking signals</b> <span class="muted"> · One count per commit and rule</span></summary>
<div class="scroller"><p class="muted">Affected commits include later restorations of the lost evidence. Unknown comparisons are excluded from rates. These estimates do not change severity.</p>
<table aria-label="Eligible commits by rule"><thead><tr>
<th>Rule</th><th>Eligible changes</th><th>Affected</th><th>Eligible</th><th>Unknown</th><th>Rate</th>
</tr></thead><tbody id="calibration-rows"></tbody></table></div>
</details>
<details id="rules" hidden>
<summary><b>Findings by rule</b> <span class="muted"> · Whole period</span></summary>
<div class="scroller"><p class="muted">Select a rule to filter the history. A commit can appear under several rules.</p>
<table aria-label="Findings by rule across the entire period"><thead><tr>
<th>Rule</th><th>Severity</th><th>Commits</th><th>Findings</th><th>Open</th><th>Resolved</th><th>Events</th><th>Unknown</th>
</tr></thead><tbody id="kinds"></tbody></table></div>
</details>
<section id="history"><h2>Commit history</h2>
${outcomes ? '<label>Follow-up <select id="outcomeFilter"><option value="">All landings</option><option value="linked">Any linked event</option><option value="pending">Pending</option><option value="mature">Mature</option></select></label>' : ""}
${comparison?.filters ?? ""}
<div class="filters">
<label>Search<input id="search" type="search" placeholder="Author, commit, path or test"></label>
<label>Severity<select id="severity"><option value="">All levels</option><option value="blocking">Blocking</option><option value="info">Informational</option></select></label>
<label>Status<select id="status"><option value="">All statuses</option><option value="outstanding">Outstanding</option><option value="resolved">Resolved</option><option value="event">Event</option><option value="unknown">Unknown</option><option value="skipped">Skipped path</option></select></label>
<label>Rule<select id="rule"><option value="">All rules</option></select></label>
<label>Area<select id="area"><option value="">All areas</option></select></label>
<button id="reset">Reset</button>
</div>
<nav><span id="count" aria-live="polite"></span><div class="row"><button id="prev">Previous</button><button id="next">Next</button></div></nav>
<div id="list"></div>
<p id="footer" class="muted">Most recent first, in first-parent order. Line numbers refer to the introducing commit or its parent. Author names come from Git. No working files are included.</p>
</section></main>
<script type="application/json" id="report">${data}</script>
<script>
const el=id=>document.getElementById(id);
const add=(root,tag,text,cls='')=>{
 const n=document.createElement(tag);
 n.className=cls;n.textContent=text;root.append(n);return n;
};
function onExpand(details,fill){
 details.ontoggle=()=>{
  if(!details.open)return;
  details.ontoggle=null;
  fill();
 };
}
const report=JSON.parse(el('report').textContent),s=report.summary;
const commits=report.commits.reverse(),short=id=>id.slice(0,12),num=n=>n.toLocaleString('en-US');
for(const row of report.ruleCalibration??[]){
 const tr=add(el('calibration-rows'),'tr');
 for(const value of [row.rule,row.basis,num(row.affected),num(row.eligible),num(row.unknown),row.rate===null?'—':(row.rate*100).toFixed(1)+'%'])add(tr,'td',value);
}
const date=v=>v.slice(0,10)+' '+v.slice(11,19);
const link=(root,label,path)=>{
 if(!report.github)return add(root,'span',label);
 const a=add(root,'a',label);
 a.href='https://'+(report.hostname||report.outcomes?.github?.hostname||'github.com')+'/'+report.github+'/'+path;
 a.target='_blank';a.rel='noopener noreferrer';return a;
};
if(report.github)document.title=report.github+' · Unslop evidence audit';
link(el('head'),(report.github||'First parent')+' · '+short(report.head),'commit/'+report.head);
el('range').textContent=date(report.from)+' – '+date(report.to)+' UTC';
${report.flow ? flowView.script : ""}
if(report.testClaims){
 const panel=el('test-claims'),claims=report.testClaims;
 panel.hidden=false;
 panel.querySelector('summary').textContent+=' · '+num(claims.supported)+' supported · '+num(claims.discrepancies)+' discrepancies · '+num(claims.unknown)+' unknown';
 onExpand(panel,()=>{
  for(const item of claims.items){
   const row=add(panel,'p','');
   link(row,'PR #'+item.pr,'pull/'+item.pr);
   row.append(' · ');link(row,short(item.commit),'commit/'+item.commit);
   row.append(' · '+item.status+' · '+item.reason);
  }
 });
}
for(const [label,value] of [['Exclusive base',report.after],['Head',report.head],['Profile',report.profileDigest],['Rules',report.ruleset]])if(value)add(el('identity'),'code',label+' · '+value).style.display='block';
const stillOpen=commits.filter(c=>c.findings.some(f=>f.severity==='blocking'&&f.status==='outstanding')).length;
el('volume').textContent=num(s.paths)+' changed paths · '+num(s.blocked)+' commits with blockers ('+num(stillOpen)+' still flagged) · '+num(s.informationalOnly)+' with information only · '+num(s.noFindings)+' without findings';
if(s.grouping){
 const g=s.grouping, note=el('grouping');
 note.hidden=false;
 add(note,'b',num(g.openItems)+(g.openItems===1?' open review item':' open review items')+' in the full audit');
 add(note,'span',' from '+num(s.blocking.outstanding)+' open blockers. Grouped '+num(g.groupedAssertions)+' assertion removal'+(g.groupedAssertions===1?'':'s')+' under '+num(g.groupedDeletions)+' deleted test'+(g.groupedDeletions===1?'':'s')+'.');
}
el('summary').textContent=num(s.all.introduced)+' findings overall · '+num(s.all.outstanding)+' outstanding · '+num(s.all.resolved)+' resolved · '+num(s.all.event)+' events · '+num(s.all.unknown)+' unknown';
if(s.byKind.ratchet)add(el('summary'),'span',' · Baselines · '+num(s.ratchets.tightened)+' tightened · '+num(s.ratchets.loosened)+' loosened · '+num(s.ratchets.unchanged)+' unchanged · '+num(s.ratchets.added)+' added');
if(s.skipped){el('notice').hidden=false;el('notice').textContent='Partial coverage. '+num(s.skipped)+' paths were skipped. Select Skipped path to inspect them.';}
if(report.shallowBoundary){el('shallow').hidden=false;el('shallow').textContent='Shallow clone. History ends at '+short(report.shallowBoundary)+'. A landing behind it with a committer time in this period would be missing.';}
const signed=n=>(n>0?'+':'')+num(n);
function showCounts(parent,counts){
 const labels={tests:'Tests',assertions:'Assertions',disabled:'Disabled',focused:'Focused',conditional:'Conditional',expectedFailures:'Expected failures',runtimeSkips:'Runtime skips',knownRows:'Known rows',dynamicTables:'Unknown row counts',dynamicTitles:'Dynamic titles'};
 const keys=Object.keys(labels).filter(k=>k==='tests'||k==='assertions'||counts.before[k]||counts.after[k]);
 const table=(root,title,entries)=>{
  const box=add(root,'div','','scroller'),t=add(box,'table',''),head=add(add(t,'thead',''),'tr','');
  add(head,'th',title);
  for(const k of keys)add(head,'th',labels[k]);
  const body=add(t,'tbody','');
  for(const row of entries){
   const tr=add(body,'tr','');
   add(tr,'th',(row.name||row.path||'Total')+(row.incomplete?' · partial':''));
   for(const k of keys){
    const td=add(tr,'td',num(row.before[k])+' → '+num(row.after[k])+' ');
    add(td,'b',signed(row.net[k]),row.net[k]<0?'tag hot':'tag');
   }
  }
 };
 if(counts.incomplete)add(parent,'p','Partial counts. Review skipped paths and parse errors.','muted');
 if(counts.gaps)add(parent,'p','Timestamps excluded intervening commits. Their changes are included between these trees.','muted');
 for(const path of counts.skipped??[])add(parent,'p','Skipped at the endpoints · '+path,'muted');
 table(parent,'Changed files',[counts,...counts.packages]);
 if(counts.assertions)add(parent,'p','Assertions · '+Object.entries(counts.assertions).map(([k,n])=>num(n)+' '+k).join(' · '),'muted');
 for(const note of counts.context??[])add(parent,'p',note,'muted');
 if(counts.files.length){
  const more=add(parent,'details','');
  add(more,'summary','By file · '+num(counts.files.length));
  onExpand(more,()=>{
   table(more,'File',counts.files);
   for(const f of counts.files)for(const note of f.context??[])add(more,'article',f.path+' · '+note,'muted');
  });
 }
}
if(report.endpoints.head){
 el('net').hidden=false;
 const e=report.endpoints;
 el('bounds').textContent=(e.base?short(e.base):'Empty tree')+' → '+short(e.head)+' · Whole period · Static declarations in changed files. A table counts as one registration.';
 showCounts(el('netCounts'),e);
}
const affected=new Map();
for(const c of commits)for(const f of c.findings){
 if(!affected.has(f.kind))affected.set(f.kind,{level:f.severity,commits:new Set()});
 const group=affected.get(f.kind);
 if(group.level!==f.severity)group.level='mixed';
 group.commits.add(c.commit);
}
el('rules').hidden=!affected.size;
const byVolume=([...affected]).sort((a,b)=>a[1].level.localeCompare(b[1].level)||b[1].commits.size-a[1].commits.size||a[0].localeCompare(b[0]));
for(const [kind,group] of byVolume){
 const t=s.byKind[kind],tr=add(el('kinds'),'tr','');
 const choose=add(add(tr,'td',''),'button',kind);
 choose.onclick=()=>{
  reset();el('rule').value=kind;el('rules').open=false;render();
  el('rule').focus();el('history').scrollIntoView();
 };
 add(add(tr,'td',''),'span',group.level,'tag '+(group.level==='info'?'':'hot'));
 for(const n of [group.commits.size,t.introduced,t.outstanding,t.resolved,t.event,t.unknown])add(tr,'td',num(n));
}
for(const [kind,t] of Object.entries(s.byKind))add(el('rule'),'option',kind+' ('+num(t.introduced)+')').value=kind;
const areas=new Set(commits.flatMap(c=>[...c.findings.map(f=>f.area),...c.counts.packages.map(p=>p.name)]));
for(const area of [...areas].sort())add(el('area'),'option',area).value=area;
const filter=['search','severity','status','rule','area'];
const outcomeRecords=${outcomes?.script ?? "null"};
if(outcomeRecords){
 filter.push('outcomeFilter');
 for(const e of report.outcomes.endpoints)add(el('outcomeFilter'),'option',e.label).value=e.id;
}
let page=0,selected=-1;
const from=Date.parse(report.from),until=Date.parse(report.to);
const width=Math.max(1,Math.ceil((until-from)/12));
const buckets=Array.from({length:12},()=>({total:0,blocked:0}));
const bucket=c=>Math.min(11,Math.floor((Date.parse(c.committedAt)-from)/width));
const bars=[];
if(commits.length>=12&&until-from>=12000){
 el('timeline').hidden=false;
 const stamp=ms=>date(new Date(ms).toISOString()).slice(5);
 el('first').textContent=stamp(from)+' UTC';el('last').textContent=stamp(until)+' UTC';
 for(const c of commits){
  const b=buckets[bucket(c)];b.total++;
  if(c.findings.some(f=>f.severity==='blocking'))b.blocked++;
 }
 const max=Math.max(...buckets.map(b=>b.total));
 buckets.forEach(({total,blocked},i)=>{
  const b=add(el('bars'),'button','');bars.push(b);
  const label=stamp(from+i*width)+' – '+stamp(Math.min(until,from+(i+1)*width))+' UTC · '+num(total)+' commits · '+num(blocked)+' with blockers';
  b.title=label;b.setAttribute('aria-label',label);
  add(b,'span','').style.height=(total-blocked)*100/max+'%';
  add(b,'span','','blocked').style.height=blocked*100/max+'%';
  b.onclick=()=>{selected=selected===i?-1:i;page=0;render();};
 });
}
const buttons=[
 ['Commits',s.commits,'',''],
 ['Open blockers',s.blocking.outstanding,'blocking','outstanding'],
 ['Resolved blockers',s.blocking.resolved,'blocking','resolved'],
 ['Informational findings',s.info.introduced,'info','']
].map(([name,n,level,state])=>{
 const b=add(el('stats'),'button',name);b.prepend(add(b,'strong',num(n)));
 b.onclick=()=>{reset();el('severity').value=level;el('status').value=state;render();};
 return {b,level,state};
});
const comparison=${comparison?.script ?? "null"};
// A filtered-out deletion must never hide an assertion that matched the filter.
function visibleLosses(c,items){
 const groups=new Map(),nested=new Set();
 if(c.lossGroups?.length){
  const visible=new Map(items.map(f=>[f.id,f]));
  for(const g of c.lossGroups){
   if(!visible.has(g.deletion))continue;
   const children=g.assertions.map(id=>visible.get(id)).filter(Boolean);
   if(children.length)groups.set(g.deletion,children);
   for(const child of children)nested.add(child.id);
  }
 }
 return {groups,nested};
}
function reset(){for(const name of filter)el(name).value='';comparison?.versions();page=0;selected=-1;}
${weekly?.script ?? ""}
function render(){
 const [q,level,state,kind,area]=filter.map(id=>el(id).value.trim());
 const scope=comparison?.scope();
 const follow=el('outcomeFilter')?.value;
 const match=t=>t.toLowerCase().includes(q.toLowerCase());
 for(const item of buttons)item.b.setAttribute('aria-pressed',String(!scope&&selected<0&&!kind&&!q&&!area&&level===item.level&&state===item.state));
 bars.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===selected)));
 el('interval').textContent=selected<0?'Select a bar to filter the commit history.':bars[selected].title;
 const hits=[];
 let total=0;
 for(const c of commits){
  if((scope&&!scope(c))||(selected>=0&&bucket(c)!==selected))continue;
  if(follow){
    const r=outcomeRecords.get(c.commit);
    if(follow==='linked'?!r.events.length:!(r.status===follow||(r.status==='mature'&&r.observed.includes(follow))))continue;
  }
  const group=!q||match(c.commit+' '+c.subject+' '+c.author);
  const items=group&&!area&&!level&&!state&&!kind?c.findings:c.findings.filter(f=>(!area||area===f.area)&&(!level||level===f.severity)&&(!state||state===f.status)&&(!kind||kind===f.kind)&&(group||match([f.path,f.currentPath,f.output,f.kind,f.resolvedBy,f.review?.subject].join(' '))));
  const omitted=(!state||state==='skipped')&&!level&&!kind&&!area?c.skipped.filter(x=>group||match(x.path)):[];
  if(!items.length&&!omitted.length&&!(group&&!level&&!state&&!kind&&(!area||c.counts.packages.some(p=>p.name===area))))continue;
  total+=items.length;hits.push({c,items,omitted});
 }
 const start=page*25;
 el('count').textContent=(hits.length?num(start+1)+'–'+num(Math.min(start+25,hits.length))+' of ':'')+num(hits.length)+' commits · '+num(total)+' findings';
 el('prev').disabled=!start;el('next').disabled=start+25>=hits.length;
 const list=el('list');list.replaceChildren();
 if(!hits.length)add(list,'p','No matching commits. Try another filter.');
 for(const {c,items,omitted} of hits.slice(start,start+25)){
  const d=add(list,'details',''),title=add(d,'summary','');
  add(title,'b',c.subject||'(untitled)');
  const m=add(title,'span','','meta');
  add(m,'code',short(c.commit));add(m,'span',c.author);add(m,'span',date(c.committedAt));
  comparison?.label(c,m);
  if(c.counts.concentrated.length)add(m,'span','Concentrated test loss','tag hot');
  const observation=outcomeRecords?.get(c.commit);
  if(observation)add(m,'span',observation.status+' · '+num(observation.events.length)+' linked','tag');
  const open=items.filter(f=>f.status==='outstanding'&&f.severity==='blocking').length;
  const losses=visibleLosses(c,items);
  add(m,'span',num(items.length)+(items.length===1?' finding':' findings'),'tag');if(open)add(m,'span',num(open)+(open===1?' open blocker':' open blockers'),'tag hot');
  const count=open-losses.nested.size;
  if(losses.nested.size)add(m,'span',num(count)+(count===1?' open review item':' open review items'),'tag');
  if(omitted.length)add(m,'span',num(omitted.length)+' skipped','tag hot');
  onExpand(d,()=>showCommit(d,c,items,omitted,observation,losses));
 }
}
function showCommit(d,c,items,omitted,observation,losses){
  const details=add(d,'article','','muted');
  link(details,'Commit '+c.commit,'commit/'+c.commit);
  add(details,'span',' · '+c.paths+(c.paths===1?' changed path':' changed paths'));
  if(c.counts.files.length)showCounts(details,c.counts);
  if(observation?.noDefect)add(d,'article','Assessed without a defect · '+observation.noDefect.source,'muted');
  for(const e of observation?.events??[]){
    const entry=add(d,'article',date(e.at)+' UTC · '+e.confidence+' '+e.kind+' · ','muted');
    if(/^git:[a-f0-9]{40}$/.test(e.source))link(entry,e.source,'commit/'+e.source.slice(4));
    else add(entry,'span',e.source);
  }
  for(const x of omitted)add(d,'article',x.path+' · '+x.reason,'muted');
  for(const f of items){
   if(losses.nested.has(f.id))continue;
   const entry=showFinding(d,c,f),children=losses.groups.get(f.id);
   if(children){
    const nested=add(entry,'details','','loss');
    add(nested,'summary',num(children.length)+' open assertion removal'+(children.length===1?'':'s')+' in this test');
    onExpand(nested,()=>children.forEach(child=>showFinding(nested,c,child)));
   }
  }
}
function showFinding(d,c,f){
   const a=add(d,'article',''),h=add(a,'div','','row');
   add(h,'b',f.kind);
   add(h,'span',f.severity+' · '+f.status,'tag '+(f.status==='resolved'?'done':f.severity==='blocking'?'hot':''));
   const ref=f.side==='before'?c.parent:c.commit;
   const label=f.path+(f.line?':'+f.line:'')+(f.side==='before'?' (parent '+short(c.parent||'root')+')':'');
   const file=add(a,'code','');
   if(ref&&f.line)link(file,label,'blob/'+ref+'/'+f.path.split('/').map(encodeURIComponent).join('/')+'#L'+f.line);
   else file.textContent=label;
   if(f.output!=='<file>')add(a,'p',f.output);
   if(f.review)add(a,'p',f.review.confidence+' · '+(f.review.subject?f.review.subject+' · ':'')+f.review.reason,'muted');
   if(f.currentPath)add(a,'p','Moved to '+f.currentPath,'muted');
   if(f.resolvedBy)link(add(a,'p','','muted'),'Resolved in '+f.resolvedBy,'commit/'+f.resolvedBy);
   else add(a,'p',f.instruction,'muted');
   return a;
}
for(const name of filter)el(name).oninput=()=>{page=0;render();};
el('reset').onclick=()=>{reset();render();};
el('prev').onclick=()=>{page--;render();};
el('next').onclick=()=>{page++;render();};
render();
</script></body></html>`;
}
