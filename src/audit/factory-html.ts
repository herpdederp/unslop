// Only opted-in reports include this panel. The functions run offline in the
// same scope as the history filters, using the report's escaped data island.
export const factoryView = {
  styles: `
#factories{background:#fff;border:1px solid #d7ddd6;border-radius:10px;padding:16px 18px;overflow-wrap:anywhere}
#factories h2,#factories h3{margin:0}
#factories h3{font-size:16px}
#factories label{font-size:13px;display:flex;align-items:center;gap:7px}
#factories select{max-width:100%}
#factories input{accent-color:#174f43;width:16px;height:16px;margin:0}
#coverage{display:flex;align-items:center;flex-wrap:wrap;gap:5px;margin:12px 0}
#coverage button,.inspect{color:#105d50;font-size:13px;border-color:#d3dfd9;padding:4px 8px}
#monitorTable th,#monitorTable td{font-size:13px;text-align:right}
#monitorTable th:first-child{text-align:left}
#monitorTable td:empty{background:#fafbf9}
#coverageWarnings p{background:#fff5e7;border-left:3px solid #b46b31;padding:8px 12px}
#rates .matched{display:block;font-size:13px;color:#35516a;margin-top:4px}
#factoryFilters select{width:100%}
#coverage button:first-child{background:#e7f2ec}
#factories .raw{border-top:1px solid #d7ddd6;padding-top:14px;margin:14px 0 4px}
#factories .periods{display:flex;flex-wrap:wrap;gap:4px 22px}
#rates{white-space:normal;table-layout:fixed;margin-top:12px}
#rates th,#rates td{text-align:left;padding:10px 8px;line-height:1.35}
#rates thead th{font-size:12px;font-weight:600;background:#f3f6f3}
#rates th:first-child{width:27%}
#rates th:last-child{width:14%}
#rates tbody th{font-weight:400}
#rates button{border:none;background:transparent;display:block;padding:3px 0;width:100%;text-align:left;color:#145a4e;text-decoration:none}
#rates button:hover{background:#edf3ef}
#rates .factoryName{text-decoration:underline;text-underline-offset:3px;font-weight:650;overflow-wrap:anywhere}
#rates .version{background:#f8faf8;font-size:13px}
#rates .version th{padding-left:22px}
#rates .version button{font-weight:400}
#rates .ratio{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:0 4px}
#rates .track{display:block;height:6px;background:#e8eeea;border-radius:3px;margin-top:6px;overflow:hidden}
#rates .track span{display:block;height:100%;background:#7c9e99}
#rates .recent .track span{background:#166755}
#rates .mobile{display:none}
#trendBars{display:flex;gap:6px;font-size:13px;font-variant-numeric:tabular-nums}
#trendBars button{flex:1;display:grid;gap:3px;align-content:start;padding:6px 2px;border-color:transparent;background:#f4f7f5}
#trendBars button:disabled{opacity:1;color:#536361}
#trendBars button:hover:enabled,#trendBars button[aria-pressed=true]{background:#e7f2ec;border-color:#166755}
#trendBars small{font-size:12px}
#trendBars .column{height:55px;display:flex;align-items:end;background:#e5ebe7;border-bottom:1px solid #b9c9c1}
#trendBars .column span{width:100%;background:#166755}
#trendBars button:disabled .column{background:repeating-linear-gradient(-45deg,#f4f7f5,#f4f7f5 4px,#dce6e1 4px,#dce6e1 6px)}
#trendSelection:not([hidden]){display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;margin:8px 0 12px;padding:6px 10px;background:#e7f2ec;color:#174f43;border-radius:6px;font-size:13px}
#drift{margin-top:18px}
#drift details{border-left:3px solid #b46b31}
#drift article{padding:12px 16px;font-variant-numeric:tabular-nums}
#drift .scanStatus{display:flex;align-items:baseline;gap:7px;flex-wrap:wrap;padding:6px 0;border-top:1px solid #e6e9e6}
#factories .method{padding:0 16px 10px}
#factoryFilters{margin-bottom:12px}
#factoryFilters label{min-width:0;flex:1 1 180px}
#factoryFilters select{width:100%}
@media(max-width:700px){
 #factories{padding:12px}
 #factories .raw label{flex-wrap:wrap}
 #rates,#rates tbody{display:block}
 #rates thead{position:absolute;clip-path:inset(50%);height:1px;width:1px;overflow:hidden}
 #rates tr{display:grid;grid-template-columns:1fr 1fr;gap:4px 12px;align-items:center;border-top:1px solid #d7ddd6;padding:8px 4px}
 #rates th:first-child,#rates td,#rates .version th{padding:2px;width:auto;min-width:0;border:0}
 #rates .version{padding-left:14px}
 #rates th{grid-row:1;grid-column:1}
 #rates td:last-child{grid-row:1;grid-column:2;text-align:right}
 #rates .mobile{display:block;font-size:12px;color:#536361}
 #trendBars{display:grid;grid-template-columns:repeat(auto-fit,minmax(20%,1fr))}
 #trendBars small{font-size:11px}
 #factoryFilters label{flex-basis:100%}
}
`,
  panel: `
<section id="factories" aria-labelledby="factoryTitle">
 <div class="ends"><h2 id="factoryTitle">Factory comparison</h2><small>Whole audit · History filters apply below</small></div>
 <p id="attribution"></p>
 <div id="coverage" aria-label="Inspect commits by coverage"></div>
 <div id="contributors" class="muted" hidden></div>
 <div id="coverageWarnings"></div>
 <details><summary><b>Attribution over time</b></summary><div class="method">
  <label>Population<select id="coverageGroup"><option>All landings</option></select></label>
  <p class="muted">Every landing in the selected population counts, including partial and empty changes. PR matches can be unassigned. Marker presence records a Git trailer key only. Coverage can shift with publication volume, missing inputs or changes in labeling.</p>
  <div class="scroller"><table id="monitorTable" aria-label="Attribution rates and counts"></table></div>
 </div></details>
 <div class="ends raw"><h3>Raw signal rates</h3>
  <label>Signal<select id="factoryMetric"></select></label>
  <label><input id="showVersions" type="checkbox">Show versions</label>
 </div>
 <div id="periods" class="periods muted"></div>
 <p class="muted">Select a name for all its commits or a raw rate for its eligible sample. Each commit counts once per signal. Matched rates hold the mix of comparable work fixed across both periods. Differences may also reflect excluded work. Changes are in percentage points (pp).</p>
 <div id="comparisonResults" aria-live="polite"></div>
 <div id="peerComparison" hidden>
  <h3 class="raw">Comparable work across factories</h3>
  <p class="muted">Each factory is compared with the other producers in the same period, source, package, task, file types and change size. Shared and disputed assignments, publishers and workflows are excluded. Each comparison uses its own matched sample. The difference is the factory rate minus the peer rate.</p>
  <div class="scroller"><table id="peerRates" aria-label="Matched signal rates across factories"></table></div>
 </div>
 <div id="factoryTrend" hidden>
  <div class="ends raw"><h3>Signal over time</h3><label>Trend factory<select id="trendFactory"></select></label></div>
  <p id="trendCaption" class="muted" aria-live="polite"></p>
  <div id="trendBars" role="group" aria-labelledby="trendCaption"></div>
 </div>
 <div id="drift"><h3>Adjusted drift scan</h3>
  <p class="muted">This scan checks all signals across possible dates within each factory. It compares similar work independently of the split and signal above. A shift calls for review. It cannot establish a defect, a cause or a factory update.</p>
  <div id="shifts"></div>
 </div>
 <details><summary><b>Coverage and method</b></summary><div class="method muted">
  <p>Eligible commits have an assigned group, a content change and no skipped files. A publisher may submit work on behalf of many factories. A direct record overrides conflicting claims and is marked disputed. Coverage counts can overlap.</p>
  <p>Calibration separates newly added conditional tests from guards on existing tests and separates test file growth from other growth. It does not change original findings or establish whether a change was appropriate.</p>
  <p>The scan weights matching groups by attribution source, task and type of work. It needs at least 30 comparable commits on each side of a date and checks that the shift persists in both halves of the later sample. Overlap is the smaller share of comparable commits across the two sides.</p>
  <p>The uncertainty bound accounts for the factories, signals and dates in this audit. It assumes independent commits. Repeated audits or related commits can make this misleading.</p>
  <span>Ruleset </span><code id="ruleset"></code>
 </div></details>
</section>`,
  filters: `
<div id="factoryFilters" class="filters">
 <label>Group<select id="factory"><option value="">All groups</option><option value="none">Unassigned</option></select></label>
 <label>Version<select id="factoryVersion"></select></label>
 <label>Period<select id="factoryPeriod"><option value="">Whole audit</option><option value="baseline">Baseline</option><option value="recent">Recent</option></select></label>
 <label>Coverage<select id="factoryCoverage"><option value="">All commits</option></select></label>
</div>
<div id="trendSelection" hidden><span id="trendRange" role="status"></span><button class="inspect" id="clearTrend">Clear interval</button></div>`,
  script: `(()=>{
 const {coverage,assignment,groups,split,ruleset,metrics,byPeriod,monitor}=report.factories;
 const factory=el('factory'),version=el('factoryVersion'),period=el('factoryPeriod'),coverageFilter=el('factoryCoverage');
 const metric=el('factoryMetric'),show=el('showVersions');
 const trend=el('trendFactory'),intervals=groups[0]?.timeline??[];
 const range=t=>date(t.from)+' – '+date(t.to)+' UTC';
 const pct=n=>(100*n).toFixed(1)+'%',points=n=>(100*n).toFixed(1)+' pp';
 const delta=n=>(n>0?'+':'')+points(n);
 const source={unknown:'Unknown',shared:'Shared work','co-author':'Mapped co-author',conflict:'Conflicting labels',record:'Commit record',author:'Author mapping',trailer:'Commit trailer',ci:'CI record','github-author':'PR author','github-label':'PR label','github-author-label':'PR author and label'};
 const versionName=v=>v===null?'Unversioned':'Version '+v;
 const categories=[
  ['eligible','Eligible',c=>c.factory.id!==null&&c.work],
  ['attributed','Attributed',c=>c.factory.id!==null],
  ['unknown','Unknown',c=>c.factory.source==='unknown'],
  ['shared','Shared',c=>c.factory.source==='shared'],
  ['conflict','Conflicting',c=>c.factory.source==='conflict'],
  ['disputed','Disputed',c=>c.factory.disputed],
  ['partial','Partial',c=>c.skipped.length],
  ['empty','Empty',c=>!c.skipped.length&&!c.work]
 ];
 filter.push(factory.id,version.id,period.id,coverageFilter.id);
 // Distinguish an absent version from an actual version named "null".
 for(const g of groups)add(factory,'option',g.id).value='id:'+g.id;
 function versions(){
  version.replaceChildren();
  add(version,'option','All versions').value='';
  const values=new Set();
  for(const g of groups)if(!factory.value||factory.value==='id:'+g.id)
   for(const v of g.versions)values.add(v.version);
  for(const v of values)add(version,'option',versionName(v)).value=JSON.stringify(v);
  version.disabled=!values.size;
 }
 versions();
 factory.addEventListener('input',versions);
 function inspect(group='',v,window='',coverage=''){
  reset();factory.value=group;versions();
  if(v!==undefined)version.value=JSON.stringify(v);
  period.value=window;coverageFilter.value=coverage;
  render();factory.focus();el('history').scrollIntoView();
 }
 function scope(){
  if(selected>=0&&period.value.startsWith('interval:'))period.value='';
  const id=factory.value,v=version.value,side=period.value;
  const interval=intervals[Number(side.split(':')[1])];
  el('trendSelection').hidden=!interval;
  el('trendRange').textContent=interval?'Selected interval · '+range(interval):'';
  highlight();
  const test=categories.find(([key])=>key===coverageFilter.value)?.[2];
  if(!id&&!v&&!side&&!test)return;
  return c=>(!id||id===(c.factory.id===null?'none':'id:'+c.factory.id))
   &&(!v||(c.factory.id!==null&&v===JSON.stringify(c.factory.version)))
   &&(!side||(interval?c.committedAt>=interval.from&&c.committedAt<=interval.to:side===(c.committedAt<split?'baseline':'recent')))
   &&(!test||test(c));
 }
 function label(c,root){
  const a=c.factory,identified=a.id!==null;
  add(root,'span',identified?a.id+' · '+versionName(a.version):source[a.source],'tag');
  if(identified)add(root,'span',(a.scope||'factory')+' · '+source[a.source]);
  if(c.factoryConfidence)add(root,'span','Confidence · '+c.factoryConfidence);
  for(const x of a.supporting??[])add(root,'span',x.scope+' · '+x.id+' · '+source[x.source]);
  for(const x of a.contributors??[])add(root,'span','Co-author · '+x.id+' · '+x.scope+(x.version?' · '+versionName(x.version):''),'tag');
  if(a.coAuthors?.unmatched)add(root,'span',a.coAuthors.unmatched+' unmapped co-author trailers');
  if(a.coAuthors?.ambiguous)add(root,'span',a.coAuthors.ambiguous+' ambiguous aliases','tag hot');
  if(a.pr)add(root,'span','PR #'+a.pr);
  if(a.markers?.length)add(root,'span','Trailers · '+a.markers.join(', '));
  for(const id of c.calibration??[])add(root,'span',metrics.find(m=>m.id===id)?.label??id,'tag');
  if(a.disputed)add(root,'span','Disputed','tag hot');
  if(a.task)add(root,'span','Task '+a.task);
  if(c.work)add(root,'span',c.work);
 }
 el('ruleset').textContent=ruleset;
 el('attribution').textContent=num(coverage.attributed)+' of '+num(coverage.total)+' commits assigned to '+num(groups.length)+(groups.length===1?' group':' groups')+'. Publisher and workflow matches alone cannot identify a coding factory.';
 if(assignment.total)el('attribution').textContent+=' Unassigned '+pct(assignment.unassignedShare)+', including '+pct(assignment.unknownShare)+' unknown.';
 const checks=[{id:'All landings',monitor},...groups];
 const population=el('coverageGroup');
 const describe=key=>key.startsWith('source:')?source[key.slice(7)]:key.replace(':',' · ').replace('pull-request','PR matched');
 for(const item of checks){
  if(item!==checks[0])add(population,'option',item.id+' · '+item.scope);
  for(const s of item.monitor.drift.shifts)
   add(el('coverageWarnings'),'p','Coverage change · '+item.id+' · '+describe(s.metric)+' · '+pct(s.baselineRate)+' → '+pct(s.recentRate)+' around '+date(s.at)+' UTC');
 }
 function drawCoverage(){
  const m=checks[population.selectedIndex].monitor,table=el('monitorTable');
  table.replaceChildren();
  const head=add(add(table,'thead',''),'tr',''),body=add(table,'tbody','');
  const columns=[m.baseline,m.recent,...m.timeline];
  for(const name of ['Measure','Baseline','Recent',...m.timeline.map(t=>date(t.from).slice(5))])add(head,'th',name).scope='col';
  const total=add(body,'tr','');add(total,'th','Landings').scope='row';
  for(const t of columns)add(total,'td',num(t.total));
  for(const key of m.metrics){
   const row=add(body,'tr','');add(row,'th',describe(key)).scope='row';
   for(const t of columns){
    const n=t.counts[key],cell=add(row,'td',t.total?pct(n/t.total):'—');
    cell.title=(t.from?range(t)+' · ':'')+num(n)+' / '+num(t.total);
   }
  }
 }
 population.onchange=drawCoverage;drawCoverage();
 for(const m of metrics)if(commits.some(c=>c.calibration?.includes(m.id)))
  categories.push(['cal:'+m.id,m.label,c=>c.calibration?.includes(m.id)]);
 for(const key of monitor.metrics.filter(k=>k.startsWith('marker:')))
  categories.push([key,describe(key),c=>c.factory.markers?.includes(key.slice(7))]);
 categories.push(['pr','Has PR match',c=>!!c.factory.pr]);
 if(assignment.contributors.length){
  const root=el('contributors');root.hidden=false;
  add(root,'p','Mapped co-authors · baseline → recent commits. A commit may have several contributors.');
  for(const entry of assignment.contributors){
   const key='contributor:'+entry.scope+':'+entry.id;
   categories.push([key,'Co-author · '+entry.id+' · '+entry.scope,c=>c.factory.contributors?.some(a=>a.id===entry.id&&a.scope===entry.scope)]);
   const b=add(root,'button',entry.id+' · '+entry.scope+' · '+num(entry.baseline)+' → '+num(entry.recent),'inspect');
   b.onclick=()=>inspect('',undefined,'',key);
  }
 }
 for(const [key,name] of categories){
  add(coverageFilter,'option',name).value=key;
  const count=key==='shared'?assignment.shared:coverage[key];
  if(!count)continue;
  const b=add(el('coverage'),'button',name+' · '+num(count));
  b.onclick=()=>inspect('',undefined,'',key);
 }
 for(const {id,label} of metrics)add(metric,'option',label).value=id;
 for(const [name,stats] of Object.entries(byPeriod)){
  const text=name==='baseline'?'Baseline before ':'Recent from ';
  add(el('periods'),'span',text+date(split)+' UTC · '+num(stats.eligible)+' of '+num(stats.total)+' eligible');
 }
 function rates(){
  const peers=groups.filter(g=>g.peers);
  el('peerComparison').hidden=!peers.length;
  const comparison=el('peerRates');comparison.replaceChildren();
  const labels=add(add(comparison,'thead',''),'tr',''),rows=add(comparison,'tbody','');
  for(const label of ['Factory','Matched here','Matched elsewhere','Factory rate','Peer rate','Difference'])add(labels,'th',label).scope='col';
  for(const group of peers){
   const row=add(rows,'tr',''),data=group.peers,r=data.rates[metric.value];
   add(row,'th',group.id).scope='row';
   for(const x of [data.factory,data.peers])add(row,'td',num(x.comparable)+' / '+num(x.total));
   if(r.delta===null)add(row,'td',data.status==='insufficient'?'Too few landings':'Too little comparable work').colSpan=3;
   else {add(row,'td',pct(r.factory));add(row,'td',pct(r.peers));add(row,'td',delta(r.delta));}
  }
  const root=el('comparisonResults');root.replaceChildren();
  const table=add(root,'table','');table.id='rates';
  table.setAttribute('aria-label','Raw rates for '+metric.selectedOptions[0].textContent);
  const header=add(add(table,'thead',''),'tr','');
  for(const name of ['Group','Baseline','Recent','Change'])add(header,'th',name).scope='col';
  const body=add(table,'tbody','');
  function row(g,p){
   const group='id:'+g.id,v=p.version,child=v!==undefined;
   const name=child?versionName(v):g.id;
   const identity=child?g.id+' · '+name:name;
   const tr=add(body,'tr','',child?'version':'');
   const title=add(tr,'th','');title.scope='row';
   const open=add(title,'button',name,'factoryName');
   open.setAttribute('aria-label','Inspect '+identity+' commits');
   open.onclick=()=>inspect(group,v);
   const adj=g.adjustment,matched=child?null:adj.rates[metric.value];
   if(!child){
    add(title,'small',g.scope+' · '+Object.entries(g.sources).map(([key,n])=>source[key]+' × '+num(n)).join(' · '));
    add(title,'small',adj.status==='adjusted'?num(adj.strata)+' matched work groups':adj.status==='insufficient'?'Too few landings':'Too little comparable work','matched');
   }
   function rate(side,text){
    const t=p[side],n=t.eligible,k=t.counts[metric.value];
    const cell=add(tr,'td','',side);
    add(cell,'span',text,'mobile').setAttribute('aria-hidden','true');
    if(!n){add(cell,'small','No sample');return;}
    const b=add(cell,'button','');
    b.onclick=()=>inspect(group,v,side,'eligible');
    b.setAttribute('aria-label',identity+' · '+text+' · '+num(k)+' of '+num(n)+' · '+pct(k/n)+'. Inspect eligible commits');
    const ratio=add(b,'span','','ratio');
    add(ratio,'b',pct(k/n));add(ratio,'small',num(k)+' / '+num(n));
    add(add(b,'span','','track'),'span','').style.width=pct(k/n);
    if(matched && matched[side]!==null)add(cell,'small','Matched '+pct(matched[side])+' · '+num(adj[side].comparable)+' of '+num(n),'matched');
    return k/n;
   }
   const before=rate('baseline','Baseline'),after=rate('recent','Recent');
   const change=add(tr,'td','');
   add(change,'span','Change','mobile').setAttribute('aria-hidden','true');
   add(change,'b',before===undefined||after===undefined?'—':delta(after-before));
   if(matched && matched.delta!==null)add(change,'small','Matched '+delta(matched.delta),'matched');
  }
  for(const g of groups){
   row(g,g);
   if(show.checked)for(const p of g.versions)row(g,p);
  }
 }
 function highlight(){
  for(const b of el('trendBars').children)
   b.setAttribute('aria-pressed',String(period.value===b.value&&factory.value==='id:'+trend.value));
 }
 function drawTrend(){
  if(!intervals.length)return;
  const root=el('trendBars'),g=groups[trend.selectedIndex],signal=metric.selectedOptions[0].textContent;
  root.replaceChildren();
  el('trendCaption').textContent=signal+' · All versions · Interval starts in UTC. Select a bar to inspect eligible commits.';
  g.timeline.forEach((t,i)=>{
   const n=t.eligible,k=t.counts[metric.value],rate=n?pct(k/n):'—';
   const b=add(root,'button','');b.value='interval:'+i;b.disabled=!n;
   const sample=n?num(k)+' of '+num(n)+' · '+rate:'No eligible commits';
   b.title=range(t)+' · '+sample;
   b.setAttribute('aria-label',g.id+' · '+signal+' · '+b.title);
   add(b,'b',rate);
   const column=add(b,'span','','column');
   if(n)add(column,'span','').style.height=rate;
   add(b,'small',n?num(k)+' / '+num(n):'No data');
   add(b,'small',date(t.from).slice(5));
   b.onclick=()=>inspect('id:'+g.id,undefined,b.value,'eligible');
  });
  highlight();
 }
 if(intervals.length){
  el('factoryTrend').hidden=false;
  for(const g of groups)add(trend,'option',g.id).value=g.id;
  const choices=add(period,'optgroup','');choices.label='Trend intervals · UTC';
  intervals.forEach((t,i)=>{add(choices,'option','From '+date(t.from)).value='interval:'+i;});
  period.addEventListener('input',()=>{selected=-1;});
  el('clearTrend').onclick=()=>{period.value='';page=0;render();period.focus();};
  trend.onchange=drawTrend;drawTrend();
 }
 if(groups.length){
  rates();metric.onchange=()=>{rates();drawTrend();};show.onchange=rates;
 }else{
  metric.disabled=true;show.disabled=true;el('drift').hidden=true;
  add(el('comparisonResults'),'p','No commits have a factory label. Check unassigned commits in the history.');
 }
 const status={insufficient:'Insufficient data',incomparable:'Insufficient comparable work','no-shift':'No sustained shift'};
 for(const g of groups){
  const scan=g.drift;
  if(!scan.shifts.length){
   const line=add(el('shifts'),'div','','scanStatus');
   add(line,'b',g.id);add(line,'span',status[scan.status],'tag');
   add(line,'small',num(g.baseline.eligible+g.recent.eligible)+' eligible · '+num(scan.candidates)+' candidate dates');
   continue;
  }
  const block=add(el('shifts'),'details','');block.open=true;
  const heading=add(block,'summary','');
  add(heading,'b',g.id+' · '+num(scan.shifts.length)+(scan.shifts.length===1?' sustained shift':' sustained shifts'));
  add(heading,'small',' · '+num(scan.candidates)+' candidate dates');
  for(const s of scan.shifts){
   const a=add(block,'article',''),h=add(a,'div','','ends');
   add(h,'b',metrics.find(m=>m.id===s.metric).label+' · '+s.direction+' from '+date(s.at)+' UTC');
   add(h,'span',delta(s.delta)+' ± '+points(s.bound),'tag hot');
   add(a,'p','Adjusted rate '+pct(s.baselineRate)+' → '+pct(s.recentRate)+' · '+num(s.before)+' commits before, '+num(s.after)+' after · '+pct(s.overlap)+' overlap');
  }
  add(add(block,'article',''),'button','Inspect '+g.id+' commits','inspect').onclick=()=>inspect('id:'+g.id);
 }
 return {versions,scope,label};
})()`,
};
