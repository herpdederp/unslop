// Values, including evidence references, always enter the page as text.
export const outcomeView = {
  styles: `
#outcomes{background:white;padding:18px;border:1px solid #d7ddd6;border-radius:12px;margin-bottom:24px}
#outcomes h2{margin:0 0 8px}
#outcomes .filters{margin:18px 0}
#outcomes .scroller{padding:0 0 12px}
#outcomes select{max-width:100%}
#outcomes th,#outcomes td{text-align:right}
#outcomes th:first-child,#outcomes td:first-child{text-align:left}
#outcomes th{background:#eef3f0;font-weight:600}
#outcomes .warn{background:#fff6e4;border-left:3px solid #bb662e;padding:9px 14px}
#outcomes h3{margin-bottom:6px;font-size:16px}
#outcomes .lead{font-weight:600;font-size:17px;color:#145a4e}
#outcomes .filters label:first-child{flex:0 1 auto}
#outcomes .filters label{min-width:0}
`,
  panel: `<section id="outcomes">
 <h2>Independent outcomes</h2>
 <p id="outcomeScope"></p>
 <details id="issueTrails" hidden><summary id="issueTrailTitle"></summary>
 <p>These issue references are leads for review across all mature landings. A closing PR alone cannot establish that the original change caused a defect. These links add no events to the rates.</p>
 <div id="issueTrailList"></div></details>
 <details id="sameTestFixes" hidden><summary id="sameTestTitle"></summary>
 <p>Later repair commits edited the same tests as these mature landings. Inspect both diffs before assigning cause. These leads do not affect outcome rates. Deleted tests link to the parent revision.</p>
 <div id="sameTestList"></div></details>
 <div class="filters">
 <label>Population<select id="outcomePopulation"></select></label>
 <label>Outcome<select id="outcomeMeasure"></select></label>
 </div>
 <p id="outcomeLimit"></p>
 <p class="lead" id="outcomeCount" aria-live="polite"></p>
 <p id="outcomePeriods"></p>
 <p id="outcomeTrend"></p>
 <div id="holdout">
 <h3>Do signals improve on change size?</h3>
 <p id="heldSample"></p>
 <p id="heldBase"></p>
 <div class="scroller"><table aria-label="Prediction on later landings"><thead><tr>
 <th>Signal</th><th>Gain over size</th><th>Gain over size and validation</th><th>Supported flagged</th><th>Supported unflagged</th><th>Path-only risk ratio</th>
 </tr></thead><tbody id="heldSignals"></tbody></table></div>
 <p class="muted">Positive gain means a lower Brier score on the same later landings. Support counts use the model with validation. The path-only risk ratio is a separate sensitivity check on all mature landings. CI failures are separate from production incidents.</p>
 </div>
 <h3>Test weakening and other blockers</h3>
 <p class="muted">Each landing appears once. A blocking test or assertion weakening takes priority over other blockers. Both ratios use landings without blockers as the reference. Matched comparisons can retain different subsets.</p>
 <div class="scroller"><table aria-label="Outcomes by blocking group"><thead><tr>
 <th>Group</th><th>Outcomes / landings</th><th>Risk ratio</th><th>95% interval</th><th>Matched ratio</th>
 </tr></thead><tbody id="weakeningRates"></tbody></table></div>
 <h3>Change size and CI validation</h3>
 <p id="sizeBaseline"></p>
 <details><summary>Outcome rates by size and validation status</summary>
 <div class="scroller"><table><thead><tr><th>Group</th><th>Outcomes / landings</th></tr></thead><tbody id="sizeBands"></tbody></table></div></details>
 <h3>Individual signals</h3>
 <div class="scroller"><table aria-label="Outcome rates by signal at landing"><thead><tr>
 <th>Signal at landing</th><th>Flagged</th><th>Unflagged</th><th>Risk ratio</th><th>95% interval</th><th>Matched ratio</th><th>Size RR</th><th>Size + CI RR</th><th>Brier lift</th><th>Precision</th><th>Recall</th>
 </tr></thead><tbody id="outcomeRates"></tbody></table></div>
 <p class="muted">Each landing counts once per outcome. The risk ratio divides the flagged rate by the unflagged rate. Matched ratios compare similar work. Dashes mean unavailable or insufficient evidence. Intervals assume independent landings and are unadjusted for multiple signals. These associations do not establish cause.</p>
 <p class="muted">Size RR compares landings in the same band of added plus deleted lines. Size + CI also matches validation status. Positive Brier lift means the signal reduced held-out prediction error compared with size alone. Each training landing completed follow-up before the split.</p>
 <details><summary>Outcome rates by landing date</summary>
 <div class="scroller"><table><thead><tr><th>Period</th><th>All mature</th><th>Any blocker</th><th>No blocker</th></tr></thead><tbody id="outcomeBins"></tbody></table></div></details>
 </section>`,
  script: `(()=>{
 const o=report.outcomes, pop=el('outcomePopulation'),measure=el('outcomeMeasure');
 const records=new Map(o.records.map(r=>[r.commit,r]));
 const groups=[o.overall,...o.groups];
 if(o.sameTestFixes){
   const details=el('sameTestFixes');
   details.hidden=false;
   el('sameTestTitle').textContent='Later repairs touching the same tests · '+num(o.sameTestFixes.length);
   onExpand(details,()=>{
     for(const lead of o.sameTestFixes){
       const later=lead.source.slice(4);
       const title=add(el('sameTestList'),'p','');
       link(title,short(lead.commit),'commit/'+lead.commit);
       add(title,'span',' → ');
       link(title,short(later),'commit/'+later);
       add(title,'span',' · '+date(lead.at)+' UTC');
       for(const match of lead.matches){
         const line=add(el('sameTestList'),'div','');
         const path=match.path.split('/').map(encodeURIComponent).join('/');
         const location=(ref,n)=>link(line,short(ref)+' '+match.path+':'+n,'blob/'+ref+'/'+path+'#L'+n);
         location(match.ref,match.line);
         add(line,'span',' → ');
         location(match.laterRef,match.laterLine);
       }
     }
   });
 }
 const trails=o.github?.issueTrails;
 if(trails?.length){
   const details=el("issueTrails");
   details.hidden=false;
   el("issueTrailTitle").textContent="Trace PRs through issues to closing PRs · "+num(trails.length);
   onExpand(details,()=>{
     for(const t of trails){
       const line=add(el("issueTrailList"),"p","");
       link(line,"PR #"+t.pr,"pull/"+t.pr);
       add(line,"span"," → ");
       link(line,"Issue #"+t.issue,"issues/"+t.issue);
       add(line,"span"," → ");
       link(line,"Closing PR #"+t.closingPR,"pull/"+t.closingPR);
     }
   });
 }
 const ratio=x=>x===null?'—':x.toFixed(2);
 const interval=ci=>ci?ratio(ci.low)+' – '+ratio(ci.high):'—';
 const pct=x=>x===null?'—':(x*100).toFixed(2)+'%';
 const rate=(k,n)=>n?num(k)+' / '+num(n)+' · '+pct(k/n):'—';
 add(pop,'option','All landings');
 for(const g of o.groups)add(pop,'option',g.id+' · '+g.scope);
 for(const e of o.endpoints)add(measure,'option',e.label).value=e.id;
 el('outcomeScope').textContent=o.days+' days of follow-up per landing through '+date(o.through)+' UTC · '+num(o.overall.total)+' mature · '+num(o.excluded.pending)+' pending · '+num(o.excluded.empty+o.excluded.partial)+' empty or partial';
 function draw(){
   const g=groups[pop.selectedIndex],id=measure.value;
   const h=o.holdout;
   el("holdout").hidden=g!==o.overall||!h;
   if(g===o.overall && h){
     const result=h.endpoints[id],lines=el("heldSignals");
     lines.replaceChildren();
     const score=x=>x===null?'—':x.toFixed(5);
     const gain=s=>s.gain===null?s.status:score(s.gain);
     const support=s=>num(s.supported)+' / '+num(s.total);
     el("heldSample").textContent=num(h.train.total)+' training · '+num(h.test.total)+' later · '+num(h.purged)+' overlapping follow-ups excluded · '+num(h.missingSize)+' missing size · '+num(h.test.validation.unknown)+' later landings with unknown pre-merge validation';
     el("heldBase").textContent='Brier score for documented events · size '+score(result.sizeOnly.brier)+' · size and pre-merge validation '+score(result.sizeAndValidation.brier);
     result.sizeAndValidation.signals.forEach((s,i)=>{
       const row=add(lines,'tr',''),coarse=result.pathOnlySensitivity[i];
       for(const value of [o.metrics.find(m=>m.id===s.metric).label,gain(result.sizeOnly.signals[i]),gain(s),support(s.flagged),support(s.unflagged),coarse.status==='adjusted'?ratio(coarse.relativeRisk):coarse.status])add(row,'td',value);
     });
   }
   const total=g.baseline.counts[id]+g.recent.counts[id];
   const notice=el('outcomeLimit');
   notice.className=g.complete?'muted':'warn';
   notice.textContent=g.complete?'All mature landings have explicit defect assessments. Precision and recall are shown for confirmed defects only.':'Incomplete outcome coverage. Rates measure documented events. A missing record does not establish that a change was defect-free.';
   el('outcomeCount').textContent=rate(total,g.total)+' · '+measure.selectedOptions[0].textContent+(id==='defect'&&g.medianDaysToDefect!==null?' · median delay '+g.medianDaysToDefect.toFixed(1)+' days':'');
   const s=g.drift.shifts.find(d=>d.metric===id);
   const ratesOverTime=g.adjustment.rates[id];
   el('outcomePeriods').textContent='Baseline → recent (from '+date(o.split)+' UTC) · '+pct(ratesOverTime.rawBaseline)+' → '+pct(ratesOverTime.rawRecent)+(g.adjustment.status==='adjusted'?' · similar work '+pct(ratesOverTime.baseline)+' → '+pct(ratesOverTime.recent):' · insufficient overlap to match periods');
   el('outcomeTrend').textContent=s?'Sustained change around '+date(s.at)+' UTC · '+pct(s.baselineRate)+' → '+pct(s.recentRate):
     ['insufficient','incomparable'].includes(g.drift.status)?'Too little comparable work to assess change over time.':'No sustained shift detected. The scan requires a change of at least 5 percentage points and can miss large relative changes in rare events.';
   const breakdown=el('weakeningRates'),w=g.weakening[id];breakdown.replaceChildren();
   for(const [key,label] of [['weakening','Test weakening'],['otherBlocking','Other blockers only'],['noBlocking','No blockers']]){
     const row=add(breakdown,'tr',''),v=w[key],c=w.vsNoBlocking[key];
     const values=c?[ratio(c.relativeRisk),interval(c.interval95),ratio(c.adjusted.relativeRisk)]:['Reference','—','—'];
     for(const value of [label,v.total?rate(v.positive,v.total):'0 landings',...values])add(row,'td',value);
   }
   const size=g.sizeBaseline,bench=size.outcomes[id];
   const score=x=>x===null?'—':x.toFixed(5);
   el('sizeBaseline').textContent=num(size.measured)+' measured · '+num(size.unmeasured)+' unknown size · '+num(size.training)+' training · '+num(size.heldOut)+' held out · Size-only Brier score '+score(bench.sizeBrier);
   const bands=el('sizeBands');bands.replaceChildren();
   for(const group of [...size.bands,...size.byValidation]){
     const row=add(bands,'tr','');
     add(row,'td',group.band?group.band+' lines changed':'CI '+group.result);
     add(row,'td',rate(group.counts[id],group.total));
   }
   const rates=el('outcomeRates');rates.replaceChildren();
   for(const p of g.comparisons[id]){
     const row=add(rates,'tr','');
     const adj=p.adjusted,bySize=bench.signals[p.metric];
     for(const value of [o.metrics.find(m=>m.id===p.metric).label,rate(p.flagged.positive,p.flagged.total),rate(p.unflagged.positive,p.unflagged.total),ratio(p.relativeRisk),interval(p.interval95),ratio(adj.relativeRisk),ratio(bySize.sizeAdjusted.relativeRisk),ratio(bySize.validationAdjusted?.relativeRisk??null),score(bySize.lift),pct(p.precision),pct(p.recall)])add(row,'td',value);
     row.children[8].title=num(bySize.supported)+' held-out landings with enough training support';
     row.children[5].title=adj.status==='adjusted'?'Matched '+num(adj.flagged.comparable)+' flagged and '+num(adj.unflagged.comparable)+' unflagged landings':'Insufficient comparable work';
   }
   const bins=el('outcomeBins');bins.replaceChildren();
   for(const [name,b] of [['Baseline',g.baseline],['Recent',g.recent],...g.timeline.map(b=>[date(b.from)+' UTC',b])]){
     const row=add(bins,'tr',''),k=b.counts[id],f=b.flaggedCounts[id];
     for(const value of [name,rate(k,b.total),rate(f,b.flagged),rate(k-f,b.total-b.flagged)])add(row,'td',value);
   }
 }
 pop.onchange=draw;measure.onchange=draw;draw();
 return records;
})()`,
};
