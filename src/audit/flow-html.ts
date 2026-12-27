// The HTML view uses only weekly totals. Render labels from the repository
// via textContent, keeping unassigned work distinct from every factory ID.
export const flowView = {
  styles: `
#flow .row{padding:14px 16px;gap:12px 20px}
#flow label{display:flex;align-items:center;gap:8px;font-weight:600;color:#34574f;font-size:14px;min-width:0}
#flow select{font-weight:400;color:#173331;max-width:100%}
#flow .muted{margin:0;padding:0 16px 14px;line-height:1.55}
#flow th{font-size:13px;color:#34574f;background:#f4f7f5}
#flow td{padding-block:10px}
@media(max-width:700px){
 #flow .row{padding:12px;gap:8px}
 #flow label{width:100%;display:grid;grid-template-columns:62px minmax(0,1fr)}
 #flow .scroller{padding:0 12px 12px}
 #flow table,#flow tbody,#flow tr{display:block}
 #flow thead{position:absolute;clip-path:inset(50%);height:1px;width:1px;overflow:hidden}
 #flow tr+tr{margin-top:14px}
 #flow td{display:flex;justify-content:space-between;gap:12px;font-weight:600;padding:7px 10px}
 #flow td:first-child{background:#edf4ef;color:#174f43;border:0;border-radius:6px}
 #flow td::before{content:attr(data-label);font-weight:400;color:#435b55}
 #flow .muted{padding-inline:12px}
}`,
  panel: '<details id="flow"><summary id="flow-title">Weekly flow and line survival</summary></details>',
  script: `
{
 const panel=el('flow'),flow=report.flow,all=flow.overall;
 const omitted=flow.survivalStatus==='not-measured';
 if(omitted)el('flow-title').textContent='Weekly flow · Line survival and rework not measured';
 const pct=x=>x===null?'—':(100*x).toFixed(1)+'%';
 const rate=x=>x===null?'—':x.toFixed(2);
 const count=(n,label)=>num(n)+' '+label+(n===1?'':'s');
 el('flow-title').textContent+=' · '+count(all.lines.productAdded,'product line')+' added · '+count(all.debt.removed,'debt signal')+' removed';
 onExpand(panel,()=>{
  const controls=add(panel,'div','','row');
  const pick=add(add(controls,'label','Factory '),'select','');
  const factories=[...new Set(flow.weekly.flatMap(w=>w.factories.map(f=>f.factory)))];
  add(pick,'option','All factories').value='';
  factories.forEach((f,i)=>add(pick,'option',f===null?'Unassigned':'Factory · '+f).value=String(i));
  const views=[
   {
    name:'Changes', titles:['Product +','Test +','No test change','Debt +','Debt −','Net debt','Net per 1k','Co-change','Direct imports'],
    cells:r=>[r.lines.productAdded,r.lines.testAdded,r.lines.withoutTests,r.debt.introduced,r.debt.removed,r.debt.delta,rate(r.debt.perThousandAdded),pct(r.coChange.share),r.coChange.directImportLandings],
    note:'No test change counts added product lines in packages without a changed test. Co-change shows the share of landings with direct weakening and product changes in the same area. The direct import count includes landings where a weakened test file imports changed code from any package.'
   },
   ...(omitted ? [] : [{
    name:'Line survival', titles:['7 days','14 days','30 days','7-day sample','14-day sample','30-day sample','Format or lint'],
    cells:r=>[...r.survival.map(h=>pct(h.share)),...r.survival.map(h=>num(h.measured)+' / '+num(h.mature)),r.formatting.landings],
    note:'Survival is the share of nonblank product lines still attributed to the landing. Each sample shows measured / mature landings. Formatting and lint sweeps are counted separately.'
   }]),
   {
    name:'Tests and ratchets', titles:['Test / product','Checks / test','Mocks / file','Tightened','Loosened','Unchanged','New baselines'],
    cells:r=>[rate(r.lines.testToProduct),rate(r.tests.assertionsPerTest),rate(r.tests.mocksPerFile),r.ratchets.tightened,r.ratchets.loosened,r.ratchets.unchanged,r.ratchets.added],
    note:'Line ratios use additions. Assertions and mocks use the resulting versions of changed test files. Ratchet counts describe edits to recognized baseline files.'
   },
   {
    name:'Exports and duplication', titles:['Imported','No importer','Removed','Unknown','New copies','Unknown landings'],
    cells:r=>[r.exports.imported,r.exports.noImporter,r.exports.removed,r.exports.unknown,r.duplication.added,r.duplication.unknownLandings],
    note:'Export usage covers visible relative imports at the last selected snapshot of each week. A missing importer is a review cue. New copies count additional matching function bodies.'
   }
  ];
  const metric=add(add(controls,'label','View '),'select','');
  views.forEach((v,i)=>add(metric,'option',v.name).value=String(i));
  const box=add(panel,'div','','scroller'),table=add(box,'table','');
  const head=add(add(table,'thead',''),'tr',''),body=add(table,'tbody','');
  const note=add(panel,'p','','muted');
  function draw(){
   const view=views[Number(metric.value)];
   head.replaceChildren();body.replaceChildren();
   const titles=['Week of (UTC)','Landings',...view.titles];
   for(const title of titles)add(head,'th',title).setAttribute('scope','col');
   table.setAttribute('aria-label',view.name+' by UTC week');
   for(const w of flow.weekly){
    const r=pick.value===''?w:w.factories.find(f=>f.factory===factories[Number(pick.value)]);
    if(!r)continue;
    const line=add(body,'tr','');
    for(const [i,value] of [w.week,r.landings,...view.cells(r)].entries())
     add(line,'td',typeof value==='number'?num(value):value).setAttribute('data-label',titles[i]);
   }
   note.textContent=body.children.length?view.note+' A dash means the rate is unavailable.':'No landings in this selection.';
  }
  draw();pick.onchange=metric.onchange=draw;
  if(all.partial||flow.coverage.unavailable||flow.coverage.peakMissingSources||flow.coverage.clockReversals||flow.coverage.gaps)
   add(panel,'p','Partial coverage. Check skipped files, gaps, timestamps and unavailable history before comparing weeks.','muted');
 });
}
`,
};
