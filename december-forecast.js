(()=>{
'use strict';
// Scenario-only cash flow: no budget write, no embedded household data.
const START='2026-11-23',END='2026-12-31',DAY=86400000;
const money=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format((Number(n)||0)/100);
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const cents=n=>Math.round(Math.max(0,Number(n)||0)*100);
const time=s=>Date.parse(String(s)+'T00:00:00Z');
const dateOK=s=>/^\d{4}-\d{2}-\d{2}$/.test(String(s||''))&&!Number.isNaN(time(s));
const iso=ms=>new Date(ms).toISOString().slice(0,10);
const add=(s,n)=>iso(time(s)+n*DAY);
const fmt=s=>new Date(time(s)).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const monthEnd=(year,month)=>new Date(Date.UTC(year,month,0)).getUTCDate();
const dayAt=(year,month,day)=>year+'-'+String(month).padStart(2,'0')+'-'+String(Math.min(monthEnd(year,month),day)).padStart(2,'0');
const between=d=>d>=START&&d<=END;
const ui={opening:null,weekly:100,buffer:500,novExtra:0,decExtra:0,novUndated:false,deferHouse:true,gasWeekly:0,christmas:0,christmasDate:'2026-12-20',controlsOpen:false};
function datesFor(item){
 if(!dateOK(item.date))return [];
 const anchor=item.date,frequency=item.frequency||'One-time',out=[];
 if(frequency==='One-time')return between(anchor)?[anchor]:[];
 if(frequency==='Weekly'||frequency==='Biweekly'){
  const step=(frequency==='Weekly'?7:14)*DAY;
  const first=Math.max(0,Math.ceil((time(START)-time(anchor))/step));
  for(let n=first;n<first+8;n++){const d=iso(time(anchor)+n*step);if(d>END)break;if(between(d))out.push(d);}
 }else if(frequency==='Monthly'||frequency==='Twice monthly'||frequency==='Every 3 months'){
  const [y,m,day]=anchor.split('-').map(Number);
  for(const [yr,mo] of [[2026,11],[2026,12]]){
   if((yr-y)*12+mo-m<0)continue;
   if(frequency==='Monthly'||frequency==='Every 3 months'){
    const monthsFromAnchor=(yr-y)*12+mo-m;
    if(frequency==='Every 3 months'&&monthsFromAnchor%3!==0)continue;
    const date=dayAt(yr,mo,day);if(date>=anchor&&between(date))out.push(date);
   }
   else{
    const first=day<=15?day:Math.max(1,day-15),second=Math.min(28,first+15);
    for(const d of [dayAt(yr,mo,first),dayAt(yr,mo,second)])if(d>=anchor&&between(d)&&!out.includes(d))out.push(d);
   }
  }
 }
 return out;
}
function datedEntries(entries,kind,warn,opt){
 const all=Array.isArray(entries)?entries:[],parents=all.filter(x=>!x.parent),children=all.filter(x=>x.parent),result=[];
 const include=(source,date,base)=>{const amount=cents(source.amount);if(amount)result.push({date,title:String(source.name||source.member||base.name||base.member||'Entry'),kind,amount:kind==='income'?amount:-amount,source:source.id});};
 for(const base of parents){
  if(kind==='bill'&&base.budgetOnly)continue;
  // A household may defer the undated House bill through December without editing its saved bill.
  if(kind==='bill'&&String(base.name||'').trim().toLowerCase()==='house'&&base.frequency==='Monthly')continue;
  if(!cents(base.amount))continue;
  if(!dateOK(base.date)){
   const isRecurring=base.frequency&&base.frequency!=='One-time';
   if(kind==='bill'&&isRecurring&&base.frequency==='Every 3 months'){
    warn.push(String(base.name||'Quarterly bill')+' is due every 3 months but has no dated first payment. It is excluded until its next due date is entered.');
   }else if(kind==='bill'&&isRecurring){
    warn.push(String(base.name||'Bill')+' has no due date. December is reserved at month-end; check whether it is also still owed in November.');
    include(base,END,base);
    result[result.length-1].kind='undated';
    if(opt.novUndated){include(base,'2026-11-30',base);result[result.length-1].kind='undated';}
   }else warn.push(String(base.name||base.member||'Entry')+' has no date and cannot be reliably forecast.');
   continue;
  }
  for(const d of datesFor(base)){
   const change=children.find(x=>x.parent===base.id&&x.date===d);
   include(change||base,d,base);
  }
 }
 for(const ch of children){
  if(kind==='bill'&&ch.budgetOnly)continue;
  const owningBill=parents.find(x=>x.id===ch.parent);
  if(kind==='bill'&&owningBill&&String(owningBill.name||'').trim().toLowerCase()==='house'&&owningBill.frequency==='Monthly')continue;
  if(!dateOK(ch.date)||!between(ch.date))continue;
  const parent=parents.find(x=>x.id===ch.parent);
  if(parent&&datesFor(parent).includes(ch.date))continue;
  include(ch,ch.date,parent||ch);
  warn.push('An adjusted '+kind+' date was included separately; check for overlapping entries.');
 }
 return result;
}
function weeks(){
 const r=[];for(let day=START;day<=END;day=add(day,7)){const weekEnd=add(day,6);r.push({start:day,end:weekEnd>END?END:weekEnd});}return r;
}
function makeForecast(state,options={}){
 const savedWeekly=Number.isFinite(Number(state?.groceryWeekly))&&state.groceryWeekly!==undefined&&state.groceryWeekly!==null?Math.max(0,Math.min(5000,Number(state.groceryWeekly))):100;
 const opt={...ui,weekly:savedWeekly,...options};
 const warn=[],events=[];
 events.push(...datedEntries(state.paychecks,'income',warn,opt));
 events.push(...datedEntries(state.bills,'bill',warn,opt));
 for(const d of state.debts||[]){
  if(!(Number(d.balance)>0)||!cents(d.minimum))continue;
  const label=String(d.name||'Credit card');
  let dates=[];
  if(dateOK(d.due)){
   dates=datesFor({date:d.due,frequency:'Monthly'});
   if(Number(d.dueDay)>=1&&Number(d.dueDay)<=31&&Number(d.due.slice(-2))!==Number(d.dueDay)){
    warn.push(label+' has a due-date/day mismatch; the full dated value is used.');
   }
  }else if(Number(d.dueDay)>=1&&Number(d.dueDay)<=31){
   dates=[dayAt(2026,12,Number(d.dueDay))];
   warn.push(label+' has no full due date; only its saved day-of-month was used for December.');
  }else{
   dates=[END];
   warn.push(label+' is missing its due date; the minimum is reserved on December 31.');
  }
  for(const day of dates){
   const isCard=String(d.type||'').trim().toLowerCase()==='credit card';
   const kind=(isCard?'minimum':'minimum-other')+(dateOK(d.due)?'':'-estimated');
   events.push({date:day,kind,title:label+' minimum',amount:-cents(d.minimum),source:d.id});
  }
 }
 const assigned=new Set([...(state.bills||[]),...(state.debts||[]),...(state.extras||[])].map(x=>x.id).filter(Boolean));
 for(const x of state.extras||[]){
  const parent=(state.paychecks||[]).find(p=>p.id===x.pay);
  const d=dateOK(x.date)?x.date:(parent&&dateOK(parent.date)?parent.date:null);
  if(d&&between(d))events.push({date:d,kind:'extra',title:'Extra debt payment',amount:-cents(x.amount),source:x.id});
  else if(cents(x.amount))warn.push('An extra payment without a date in this period is excluded.');
 }
 for(const x of state.transactions||[]){
  if(!dateOK(x.date)||!between(x.date)||assigned.has(x.source)||!['expense','debt'].includes(x.kind))continue;
  events.push({date:x.date,kind:'transaction',title:String(x.name||'Transaction'),amount:-cents(x.amount),source:x.id});
 }
 const opening=Math.round(Number(opt.opening===null?state.opening:opt.opening||0)*100);
 const reserve=(date,amount,label)=>{const v=cents(amount);if(v)events.push({date,kind:'reserve',title:label,amount:-v});};
 reserve('2026-11-30',opt.novExtra,'Other November spending (what-if)');
 reserve(END,opt.decExtra,'Other December spending (what-if)');
 // Unknown holiday and fuel spending are explicit, editable what-if inputs (zero is not treated as a known actual).
 const christmasCost=cents(opt.christmas),gasCost=cents(opt.gasWeekly);
 const christmasDate=dateOK(opt.christmasDate)&&between(opt.christmasDate)&&opt.christmasDate.slice(0,7)==='2026-12'?opt.christmasDate:'2026-12-20';
 if(christmasCost)events.push({date:christmasDate,kind:'christmas',title:'Christmas spending (what-if)',amount:-christmasCost});
 if(gasCost)for(const week of weeks())events.push({date:week.start,kind:'gas',title:'Gas allowance (what-if)',amount:-gasCost});
 const grossTotals=month=>({
  income:events.filter(e=>e.date.startsWith(month)&&e.kind==='income').reduce((s,e)=>s+e.amount,0),
  bill:events.filter(e=>e.date.startsWith(month)&&['bill','undated'].includes(e.kind)).reduce((s,e)=>s-e.amount,0),
  minimum:events.filter(e=>e.date.startsWith(month)&&e.kind.startsWith('minimum')).reduce((s,e)=>s-e.amount,0),
  cardMinimum:events.filter(e=>e.date.startsWith(month)&&['minimum','minimum-estimated'].includes(e.kind)).reduce((s,e)=>s-e.amount,0),
  otherDebtMinimum:events.filter(e=>e.date.startsWith(month)&&['minimum-other','minimum-other-estimated'].includes(e.kind)).reduce((s,e)=>s-e.amount,0),
  other:events.filter(e=>e.date.startsWith(month)&&['extra','transaction','reserve'].includes(e.kind)).reduce((s,e)=>s-e.amount,0),
  gas:events.filter(e=>e.date.startsWith(month)&&e.kind==='gas').reduce((s,e)=>s-e.amount,0),
  christmas:events.filter(e=>e.date.startsWith(month)&&e.kind==='christmas').reduce((s,e)=>s-e.amount,0)
 });
 const calcBase={nov:grossTotals('2026-11'),dec:grossTotals('2026-12')};
 const scenario=weeks(),baseDays=[],byDate=new Map();
 for(const e of events){if(!byDate.has(e.date))byDate.set(e.date,[]);byDate.get(e.date).push(e);}
 let running=opening;
 for(let d=START;d<=END;d=add(d,1)){
  for(const e of byDate.get(d)||[])running+=e.amount;
  baseDays.push({date:d,balance:running});
 }
 const baseMap=new Map(baseDays.map(e=>[e.date,e.balance]));
 const weeklyBase=cents(opt.weekly),buffer=cents(opt.buffer);
 let spentGroceries=0,carriedGroceryAllowance=0;
 const groceryEvents=[];
 for(const w of scenario){
  const previous=w.start===START?opening:(baseMap.get(add(w.start,-1))??opening)-spentGroceries;
  const lookout=add(w.end,7)>END?END:add(w.end,7);
  const future=baseDays.filter(d=>d.date>=w.start&&d.date<=lookout).map(d=>d.balance-spentGroceries);
  const lowest=Math.min(previous,...future);
  let mode='Not set',factor=0,reason='Set a weekly grocery budget to see shopping recommendations.';
  if(weeklyBase>0){
   if(lowest<buffer+weeklyBase*1.5){mode='Light';factor=0.6;reason='Tight cash ahead or below your safety cushion: buy essentials and avoid a stock-up.';}
   else if(lowest>=buffer+weeklyBase*5 && carriedGroceryAllowance>=Math.round(weeklyBase*.4)){mode='Stock-up';factor=1.4;reason='A lighter grocery week saved enough allowance for this larger trip, and the projected cash cushion can support it.';}
   else {mode='Regular';factor=1;reason='Allow a normal grocery trip while keeping cash for upcoming bills.';}
  }
  const suggested=Math.round(weeklyBase*factor);
  // Recorded grocery purchases are already expenses. Reserve only the unspent
  // portion of this week's allowance to avoid subtracting them twice.
  const recordedGrocery=events.filter(e=>e.kind==='transaction'&&e.date>=w.start&&e.date<=w.end&&(state.transactions||[]).some(t=>t.id===e.source&&t.category==='Groceries')).reduce((sum,e)=>sum-e.amount,0);
  const reserved=Math.max(0,weeklyBase-recordedGrocery);
  carriedGroceryAllowance=Math.max(0,carriedGroceryAllowance+weeklyBase-suggested);
  w.mode=mode;w.cost=reserved;w.recordedGrocery=recordedGrocery;w.suggested=suggested;w.why=reason;w.forwardLowest=lowest;
  if(reserved){groceryEvents.push({date:w.start,kind:'grocery',title:'Remaining weekly grocery allowance (after recorded groceries)',amount:-reserved});spentGroceries+=reserved;}
 }
 const all=events.concat(groceryEvents);
 const eventMap=new Map();
 for(const e of all){if(!eventMap.has(e.date))eventMap.set(e.date,[]);eventMap.get(e.date).push(e);}
 for(const v of eventMap.values())v.sort((a,b)=>b.amount-a.amount);
 const days=[],detail=[];
 running=opening;
 for(let d=START;d<=END;d=add(d,1)){
  for(const e of eventMap.get(d)||[]){running+=e.amount;detail.push({...e,balance:running});}
  days.push({date:d,balance:running});
 }
 const dmap=new Map(days.map(d=>[d.date,d.balance]));
 for(const w of scenario){
  const observations=days.filter(d=>d.date>=w.start&&d.date<=w.end);
  const openingBalance=w.start===START?opening:dmap.get(add(w.start,-1));
  w.close=dmap.get(w.end);
  w.low=Math.min(openingBalance,...observations.map(d=>d.balance));
  w.high=Math.max(openingBalance,...observations.map(d=>d.balance));
  // Determine if cash goes negative BEFORE another deposit. Week-end cash by
  // itself can conceal a missed due date, so preserve the date of the low.
  const firstBelowZero=observations.find(d=>d.balance<0);
  w.shortfallDate=w.low<0?(openingBalance<0?w.start:firstBelowZero?.date||w.start):null;
  w.lowDate=observations.reduce((best,d)=>d.balance<best.balance?d:best,{date:w.start,balance:openingBalance}).date;
  const nextIncome=w.shortfallDate?detail.find(e=>e.kind==='income'&&e.date>w.shortfallDate):null;
  w.nextIncome=nextIncome?{date:nextIncome.date,amount:nextIncome.amount}:null;
  w.income=detail.filter(e=>e.kind==='income'&&e.date>=w.start&&e.date<=w.end).reduce((s,e)=>s+e.amount,0);
  const weekEntries=detail.filter(e=>e.date>=w.start&&e.date<=w.end);
  const by=k=>-weekEntries.filter(e=>e.kind===k).reduce((sum,e)=>sum+Math.min(0,e.amount),0);
  w.open=openingBalance;
  w.categories={
   bills:by('bill')+by('undated'),
   cards:by('minimum')+by('minimum-estimated'),
   otherDebt:by('minimum-other')+by('minimum-other-estimated'),
   groceries:by('grocery'),
   gas:by('gas'),
   christmas:by('christmas'),
   other:by('reserve')+by('extra')+by('transaction')
  };
  w.out=Object.values(w.categories).reduce((sum,v)=>sum+v,0);
  w.bills=w.out-w.categories.groceries;
  w.events=weekEntries;
  if(w.open+w.income-w.out!==w.close)warn.push('Week of '+w.start+' does not reconcile; please verify the forecast.');
 }
 const grocNov=-groceryEvents.filter(e=>e.date.startsWith('2026-11')).reduce((s,e)=>s+e.amount,0);
 const grocDec=-groceryEvents.filter(e=>e.date.startsWith('2026-12')).reduce((s,e)=>s+e.amount,0);
 const novClose=dmap.get('2026-11-30'),decClose=dmap.get(END);
 const excludingGroceries={nov:calcBase.nov.income-calcBase.nov.bill-calcBase.nov.minimum-calcBase.nov.other-calcBase.nov.gas-calcBase.nov.christmas,dec:calcBase.dec.income-calcBase.dec.bill-calcBase.dec.minimum-calcBase.dec.other-calcBase.dec.gas-calcBase.dec.christmas};
 const observed=days.map(d=>({date:d.date,value:d.balance}));
 const high=observed.reduce((a,b)=>b.value>a.value?b:a);
 const low=observed.reduce((a,b)=>b.value<a.value?b:a);
 if(!cents(opt.christmas))warn.push('Christmas spending is TBD and is not deducted yet.');
 if(!cents(opt.gasWeekly))warn.push('Gas spending is TBD and is not deducted yet.');
 const negatives=days.filter(d=>d.balance<0);
 if(negatives.length)warn.push('One or more projected days fall below $0. A positive month-end amount does not guarantee bills can be covered on time.');
 if(opt.weekly===100)warn.push('Your weekly grocery budget is $100. This is a reserved planning allowance, not a recorded grocery purchase.');
 if((state.bills||[]).some(b=>!b.parent&&String(b.name||'').trim().toLowerCase()==='house'&&cents(b.amount)>0))warn.push('The House bill is intentionally excluded from this cash forecast and remains unchanged in Bills.');
 if(!opt.novUndated&&(state.bills||[]).some(b=>!b.parent&&b.frequency&&b.frequency!=='One-time'&&!dateOK(b.date)&&String(b.name||'').trim().toLowerCase()!=='house'))warn.push('Other undated recurring bills are NOT charged in November. Enable the November reserve if they are still owed.');
 warn.push('Starting cash is not date-stamped in your budget. Confirm the amount available BEFORE November 23 paychecks and payments to prevent double-counting.');
 if((state.debts||[]).some(d=>Number(d.balance)>0&&Number(d.minimum)>0&&String(d.type||'').trim().toLowerCase()!=='credit card'))warn.push('Payments on accounts categorized Other are included under Other debts in this Dashboard. Debt Payoff models only accounts marked Credit Card.');
 if((state.transactions||[]).some(t=>dateOK(t.date)&&between(t.date)&&!t.source&&['expense','debt'].includes(t.kind)&&/\b(cc|credit.?card|card)\b/i.test(String(t.name||''))))warn.push('A separately entered card payment appears under Transactions. Check that it is not already covered by a scheduled card minimum to avoid counting one payment twice.');
 const summary={opening,nov:calcBase.nov,dec:calcBase.dec,novClose,decClose,grocNov,grocDec,excludingGroceries,high,low,negativeDays:negatives.length,gasCost,christmasCost};
 return {summary,days,weeks:scenario,events:detail,warnings:[...new Set(warn)],options:opt};
}
function plot(f){
 const W=980,H=374,L=91,R=31,T=44,B=65;
 const all=f.days.map(d=>d.balance).concat([f.summary.opening]);
 const min=Math.min(...all,0),max=Math.max(...all,0);
 const extent=Math.max(150000,max-min),lo=min-extent*.10,hi=max+extent*.13;
 const X=i=>L+(W-L-R)*i/(f.days.length-1);
 const Y=v=>T+(H-T-B)*(hi-v)/(hi-lo);
 const stepPath=f.days.map((d,i)=>i===0?'M'+X(i).toFixed(1)+','+Y(d.balance).toFixed(1):'H'+X(i).toFixed(1)+'V'+Y(d.balance).toFixed(1)).join(' ');
 const zero=lo<0&&hi>0?'<line x1="'+L+'" x2="'+(W-R)+'" y1="'+Y(0).toFixed(1)+'" y2="'+Y(0).toFixed(1)+'" stroke="#ff9da5" stroke-width="2" stroke-dasharray="7 5"/>':'';
 const ticks=[0,.25,.5,.75,1].map(p=>{const value=lo+(hi-lo)*p,y=Y(value);return '<line x1="'+L+'" x2="'+(W-R)+'" y1="'+y+'" y2="'+y+'" stroke="#35445e" stroke-dasharray="4 6"/><text x="'+(L-12)+'" y="'+(y+4)+'" text-anchor="end" font-size="13" fill="#c1cfe0">'+esc(new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:1}).format(value/100))+'</text>'}).join('');
 const labels=[0,6,13,20,27,34,38].map(i=>'<text x="'+X(i)+'" y="'+(H-16)+'" text-anchor="middle" font-size="13" fill="#c8d3e5">'+fmt(f.days[i].date)+'</text>').join('');
 const divider=X(7)-((X(7)-X(6))/2);
 const monthDivision='<line x1="'+divider+'" x2="'+divider+'" y1="'+T+'" y2="'+(H-B)+'" stroke="#d2a36d" stroke-width="2" stroke-dasharray="6 5"/><text x="'+(divider+8)+'" y="'+(T+8)+'" font-size="13" fill="#f1cf99">December</text>';
 const points=f.weeks.map(w=>{const i=f.days.findIndex(d=>d.date===w.end);return '<circle cx="'+X(i)+'" cy="'+Y(w.close)+'" r="5" stroke="#ecf4ff" stroke-width="1.5" fill="#7e97e2"><title>'+fmt(w.end)+' week end: '+money(w.close)+'</title></circle>'}).join('');
 function marker(hit,color,caption,position){
  const i=f.days.findIndex(d=>d.date===hit.date),x=X(i),y=Y(hit.value),label=caption+' '+money(hit.value);
  const width=Math.min(230,label.length*7.5+24),px=Math.max(L,Math.min(W-R-width,x-width/2));
  const py=position==='above'?Math.max(1,y-56):Math.min(H-B-35,y+17);
  return '<circle cx="'+x+'" cy="'+y+'" r="8" fill="'+color+'" stroke="#eef8ff" stroke-width="1.5"/><rect x="'+px+'" y="'+py+'" width="'+width+'" height="32" rx="7" fill="#101827" stroke="'+color+'"/><text x="'+(px+9)+'" y="'+(py+21)+'" font-size="14" fill="#f1f6ff">'+esc(label)+'</text>';
 }
 const high=marker(f.summary.high,'#82e2bd','HIGH',f.summary.high.value>f.summary.low.value?'above':'below');
 const low=marker(f.summary.low,'#ffacac','LOW','below');
 return '<div class="dec-chart" style="overflow:auto"><svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Projected remaining November and December cash balance, with labeled high and low and Sunday week ending markers" style="width:100%;min-width:650px;height:auto"><rect x="'+L+'" y="'+T+'" width="'+(W-R-L)+'" height="'+(H-T-B)+'" rx="8" fill="#132234"/>'+ticks+zero+monthDivision+'<path d="'+stepPath+'" stroke="#83d0f5" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>'+points+high+low+labels+'</svg></div>';
}

function weeklyBreakdown(f,context){
 let html='<section class="wk-section"><div class="wk-head"><div><h3>Week-by-week money in & money out</h3><p class="hint">Each week carries its ending balance into the next. Includes confirmed entries and editable spending estimates.</p></div><button type="button" id="wkChangePlan" class="compact">Edit spending estimates</button></div>';
 const TBD='<span class="wk-tbd">TBD — not deducted</span>';
 const cushion=cents(f.options.buffer);
 const riskWeeks=f.weeks.filter(w=>w.low<0);
 if(riskWeeks.length){
  html+='<div class="wk-overview" role="alert"><strong>⚠ '+riskWeeks.length+' week'+(riskWeeks.length===1?'':'s')+' with projected cash below $0 during the week</strong><p>A positive week-ending balance does not mean every bill can be covered on its due date. Review the red week'+(riskWeeks.length===1?'':'s')+' below.</p><div class="wk-risk-links">';
  for(const w of riskWeeks)html+='<a href="#wk-'+esc(w.start)+'">'+esc(fmt(w.start))+'–'+esc(fmt(w.end))+': '+money(-w.low)+' needed by '+esc(fmt(w.lowDate))+'</a>';
  html+='</div></div>';
 }
 html+='<div class="wk-legend" aria-label="Week status colors"><span class="wk-key wk-key-safe">● Covered</span><span class="wk-key wk-key-tight">● Low cash cushion</span><span class="wk-key wk-key-risk">● Cash shortfall</span></div>';
 for(const w of f.weeks){
  const startLabel=fmt(w.start),endLabel=fmt(w.end),details=w.events||[],c=w.categories;
  const sign=w.income-w.out;
  const status=w.low<0?'risk':w.low<cushion?'tight':'safe';
  const statusLabel=status==='risk'?'Cash shortfall':status==='tight'?'Low cash cushion':'Bills covered';
  const mode=w.mode==='Light'?'dec-light':w.mode==='Stock-up'?'dec-heavy':'dec-regular';
  html+='<article id="wk-'+esc(w.start)+'" class="wk-card wk-'+status+'"><div class="wk-top"><div><strong class="wk-dates">'+esc(startLabel)+' – '+esc(endLabel)+'</strong><small>Week ending '+esc(endLabel)+'</small></div><div class="wk-top-right"><span class="wk-status wk-status-'+status+'"><span aria-hidden="true">●</span> '+statusLabel+'</span><span class="dec-grocery '+mode+'">'+(w.mode==='Not set'?'No groceries budget':esc(w.mode)+' trip suggested')+'</span></div></div>';
  if(status==='risk'){
   html+='<div class="wk-cash-alert wk-cash-alert-risk" role="note"><strong>⚠ '+money(-w.low)+' additional cash needed by '+esc(fmt(w.lowDate))+'</strong><p>The projected balance first falls below $0 on <b>'+esc(fmt(w.shortfallDate))+'</b>, reaching <b>'+money(w.low)+'</b> on <b>'+esc(fmt(w.lowDate))+'</b>.';
   if(w.nextIncome)html+=' Next recorded paycheck: <b>'+esc(fmt(w.nextIncome.date))+' ('+money(w.nextIncome.amount)+')</b>.';
   else html+=' No later paycheck is scheduled within this forecast window.';
   html+=' Consider moving a planned expense or confirming a later payment date with the biller.</p></div>';
  }else if(status==='tight'){
   html+='<div class="wk-cash-alert wk-cash-alert-tight"><strong>Low cash cushion</strong><p>Cash stays at or above $0 but reaches '+money(w.low)+' on '+esc(fmt(w.lowDate))+', below your '+money(cushion)+' safety cushion. Bills are covered under the entered assumptions.</p></div>';
  }
  html+='<div class="wk-figures"><div><small>Starting</small><b>'+money(w.open)+'</b></div><div class="wk-in"><small>Money in</small><b>+'+money(w.income)+'</b></div><div class="wk-out"><small>Money out</small><b>−'+money(w.out)+'</b></div><div class="wk-ending"><small>Ending cash</small><b>'+money(w.close)+'</b></div></div>';
  html+='<div class="wk-categories"><span>Bills <b>'+money(c.bills)+'</b></span><span>Credit cards <b>'+money(c.cards)+'</b></span><span>Other debts <b>'+money(c.otherDebt)+'</b></span><span>Groceries reserved <b>'+money(c.groceries)+'</b></span><span>Gas '+(f.options.gasWeekly>0?'<b>'+money(c.gas)+'</b>':TBD)+'</span><span>Christmas '+(f.options.christmas>0?'<b>'+money(c.christmas)+'</b>':TBD)+'</span><span>Other <b>'+money(c.other)+'</b></span></div>';
  html+='<div class="wk-bottom"><span>Net this week <b class="'+(sign<0?'dec-red':'dec-green')+'">'+(sign<0?'−':'+')+money(Math.abs(sign))+'</b></span><span>Lowest cash <b class="'+(w.low<0?'dec-red':status==='tight'?'wk-yellow':'')+'">'+money(w.low)+'</b> <small>('+esc(fmt(w.lowDate))+')</small></span></div>';
  html+='<details class="wk-detail"><summary>See individual payments and paychecks ('+details.length+')</summary>';
  if(details.length){
   for(const e of details)html+='<div class="wk-transaction"><time>'+esc(fmt(e.date))+'</time><span>'+esc(e.title)+'</span><b class="'+(e.amount>=0?'dec-green':'dec-red')+'">'+(e.amount>=0?'+':'−')+money(Math.abs(e.amount))+'</b></div>';
  }else html+='<p class="hint">No dated activity this week.</p>';
  html+='</details></article>';
 }
 html+='<p class="hint"><strong>Cash shown includes your FULL saved weekly grocery budget</strong>: recorded grocery purchases count toward that amount, and only the remaining allowance is reserved. If purchases exceed the budget, the excess is also deducted. Scheduled debt minimums are deducted, not full outstanding debt balances. House is excluded. Christmas and gas are not deducted until you enter estimates; <strong>TBD does not mean $0 spending</strong>. If you also enter grocery purchases as transactions, check for double-counting.</p></section>';
 return html;
}
function render(state){
 const f=makeForecast(state),s=f.summary,round=n=>money(n);
 const cell=(label,value,css='')=>'<div class="dec-stat"><small>'+esc(label)+'</small><strong class="'+css+'">'+round(value)+'</strong></div>';
 let html='<section id="decForecast"><div class="dec-lede"><strong>November 23 – December 31, 2026</strong>. Plan weekly income and spending with your actual saved bills and paychecks. The house payment is ignored in these forecasts. Christmas and gas remain unbudgeted until you enter estimates.</div>';
 html+='<div class="dec-stats">'+cell('November 30 cash',s.novClose,s.novClose<0?'dec-red':'')+cell('December 31 cash',s.decClose,s.decClose<0?'dec-red':'')+cell('Total Christmas scenario',s.christmasCost)+cell('Weekly gas allowance',cents(f.options.gasWeekly))+'</div>';
 html+='<div class="wk-warning"><strong>Not a final after-everything balance</strong><p>All saved dated bills, minimum debt payments, expenses, and your <strong>weekly grocery budget (minus any grocery purchases already recorded)</strong> are deducted. Gas and Christmas have no estimates yet and are <strong>not deducted</strong>. Enter amounts below to include them. Only your grocery budget saves automatically.</p></div>';
 html+='<details id="wkPlanDetails" class="wk-plan-details" '+(ui.controlsOpen?'open':'')+'><summary><strong>Christmas, gas & groceries — edit estimates</strong><span>Change amounts whenever you have a clearer picture.</span></summary>';
 html+='<div class="dec-inputs"><label class="field">Christmas spending estimate ($)<input id="decChristmas" type="number" min="0" max="100000" step="25" value="'+f.options.christmas+'" placeholder="TBD"></label><label class="field">Christmas shopping date (estimated)<input id="decChristmasDate" type="date" min="2026-12-01" max="2026-12-31" value="'+esc(f.options.christmasDate)+'"></label><label class="field">Gas allowance each week ($)<input id="decGasWeekly" type="number" min="0" max="10000" step="10" value="'+f.options.gasWeekly+'" placeholder="TBD"></label><label class="field">Weekly groceries reserved each week ($) · saves automatically<input id="decWeekly" type="number" min="0" max="5000" step="5" value="'+f.options.weekly+'"></label><label class="field">Minimum cash cushion ($)<input id="decBuffer" type="number" min="0" max="50000" step="50" value="'+f.options.buffer+'"></label><label class="field">Starting cash before Nov 23 entries ($)<input id="decOpening" type="number" step="0.01" value="'+(f.options.opening===null?Number(state.opening)||0:f.options.opening)+'"></label><label class="field">Other spending through Nov 30 ($)<input id="decNovExtra" type="number" min="0" step="10" value="'+f.options.novExtra+'"></label><label class="field">Other December spending ($)<input id="decDecExtra" type="number" min="0" step="10" value="'+f.options.decExtra+'"></label><label class="field"><span>Other undated bills still unpaid in November?</span><span class="dec-check"><input type="checkbox" id="decNovUndated" '+(f.options.novUndated?'checked':'')+'> Reserve these too</span></label></div>';
 html+='<p class="hint">Changes to weekly groceries save to your shared household budget automatically. Other fields here are temporary planning estimates. Christmas and gas remain TBD until you enter an amount; the grocery budget is reserved for planning rather than verified purchases.</p></details>';
 html+=weeklyBreakdown(f,'dashboard');
 const breakdown=(label,obj,grocery)=>'<div class="dec-breakdown"><strong>'+label+'</strong><div>Expected paychecks <b>'+round(obj.income)+'</b></div><div>Bills <b>−'+round(obj.bill)+'</b></div><div>Credit-card minimums <b>−'+round(obj.cardMinimum)+'</b></div><div>Other debt minimums <b>−'+round(obj.otherDebtMinimum)+'</b></div><div>Groceries reserved <b>−'+round(grocery)+'</b></div><div>Gas allowance <b>'+(f.options.gasWeekly>0?'−'+round(obj.gas):'TBD')+'</b></div><div>Christmas spending <b>'+(f.options.christmas>0?'−'+round(obj.christmas):'TBD')+'</b></div><div>Other expenses <b>−'+round(obj.other)+'</b></div><div class="dec-total">Net change <b>'+round(obj.income-obj.bill-obj.minimum-grocery-obj.gas-obj.christmas-obj.other)+'</b></div></div>';
 html+='<details class="wk-month-details"><summary>Show November and December monthly totals</summary><div class="dec-breakdowns">'+breakdown('Remaining November',s.nov,s.grocNov)+breakdown('December',s.dec,s.grocDec)+'</div></details>';
 if(f.warnings.length)html+='<details class="dec-warnings"><summary><strong>Dates and assumptions to verify ('+f.warnings.length+')</strong></summary><ul>'+f.warnings.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul></details>';
 html+='<p class="hint">All balances are estimated. Weekly totals include the same scheduled bills and card minimums you entered, plus any what-if allowances above. Undated bills and exact payment timing can change the outcome. Neither this table nor the grocery plan makes payments.</p></section>';
 return html;
}
function bind(state,saveWeekly){
 const root=document.getElementById('decForecast');if(!root)return;
 const onChange=(event)=>{
  const get=id=>root.querySelector('#'+id);
  ui.opening=Number(get('decOpening').value)||0;
  ui.weekly=Math.max(0,Math.min(5000,Number(get('decWeekly').value)||0));
  ui.buffer=Math.max(0,Math.min(50000,Number(get('decBuffer').value)||0));
  ui.novExtra=Math.max(0,Number(get('decNovExtra').value)||0);
  ui.decExtra=Math.max(0,Number(get('decDecExtra').value)||0);
  ui.novUndated=get('decNovUndated').checked;
  ui.gasWeekly=Math.max(0,Math.min(10000,Number(get('decGasWeekly').value)||0));
  ui.christmas=Math.max(0,Math.min(100000,Number(get('decChristmas').value)||0));
  ui.christmasDate=get('decChristmasDate').value;
  ui.controlsOpen=get('wkPlanDetails').open;
  if(event.target?.id==='decWeekly'){
   const amount=Math.round(ui.weekly*100)/100;
   const previous=Number.isFinite(Number(state.groceryWeekly))&&state.groceryWeekly!==undefined&&state.groceryWeekly!==null?Number(state.groceryWeekly):100;
   if(amount!==previous){if(typeof saveWeekly==='function')saveWeekly(amount);else state.groceryWeekly=amount;}
  }
  root.outerHTML=render(state);bind(state,saveWeekly);
 };
 for(const id of ['decOpening','decWeekly','decBuffer','decNovExtra','decDecExtra','decNovUndated','decGasWeekly','decChristmas','decChristmasDate'])root.querySelector('#'+id).addEventListener('change',onChange);
 const settings=root.querySelector('#wkPlanDetails');
 settings.addEventListener('toggle',()=>{ui.controlsOpen=settings.open});
 root.querySelector('#wkChangePlan')?.addEventListener('click',()=>{settings.open=true;ui.controlsOpen=true;settings.scrollIntoView({behavior:'smooth',block:'start'});});
}
function dashboard(state){
 return render(state);
}
window.DecemberForecast={forecast:makeForecast,render,bind,dashboard,datesFor};
})();