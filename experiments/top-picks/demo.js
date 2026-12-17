// Generated records only: no folder picker, file reads, persistent state, or outbound transport.
const now = Date.UTC(2026,11,14,12);
const owner = 'demo-player';
const make=(id,title,day,hour,finalHits,audience='public',verified=true)=>({id,title,createdAt:Date.UTC(2026,11,day,hour),finalHits,finalHitsVerified:verified,revision:'v1',ownerId:owner,audience,available:true,blocked:false});
const clips=[
  make('lift','Last stand on the lift',13,19,4),
  make('bridge','The bridge retake',13,20,3),
  make('anchor','Overtime anchor',12,10,5),
  make('flank','The side-door flank',13,14,3),
  make('private','Private scrim',13,12,9,'private'),
  make('link','Unlisted practice clip',13,14,8,'unlisted'),
  make('assist','Unconfirmed KO',13,16,7,'public',false)
];
const grants=new Map();
const byId=id=>document.getElementById(id);
const els={enabled:byId('enable'),limit:byId('limit'),cadence:byId('cadence'),source:byId('source'),list:byId('list'),status:byId('status'),period:byId('period')};
const node=(tag,txt,cls)=>{const el=document.createElement(tag);if(txt!==undefined)el.textContent=String(txt);if(cls)el.className=cls;return el};
function render(){
  const enabled=els.enabled.checked;
  const out=TopPicks.preview({enabled,limit:Number(els.limit.value),cadence:els.cadence.value,ownerId:owner},clips,[...grants.values()],now);
  els.list.replaceChildren();
  els.period.textContent=out.period ? new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'}).formatRange(new Date(out.period[0]),new Date(out.period[1]-1))+' · UTC' : 'Awaiting opt-in';
  els.status.textContent=out.state==='off'?'Preview off. No picks selected.':!out.items.length?'No eligible picks for this period. Approve an example below or try the weekly window.':out.items.length+' local '+(out.items.length===1?'pick':'picks')+' · 0 uploads';
  out.items.forEach((item,i)=>{
    const li=node('li');li.append(node('span',String(i+1).padStart(2,'0'),'num'),node('span',clips.find(c=>c.id===item.id).title),node('strong',item.finalHits+' finals'));els.list.append(li);
  });
  for(const inp of els.source.querySelectorAll('input'))inp.disabled=!enabled || inp.dataset.allowed!=='yes';
}
for (const c of clips) {
  const canApprove=c.audience==='public' && c.finalHitsVerified;
  const row=node('label',undefined,'record');const inp=node('input');inp.type='checkbox';inp.dataset.allowed=canApprove?'yes':'no';inp.id='approve-'+c.id;
  const details=node('span');details.append(node('strong',c.title),node('small','Dec '+new Date(c.createdAt).getUTCDate()+' · '+(c.finalHitsVerified?c.finalHits+' confirmed final hits':'final hits not verified')));
  const badge=node('span',!canApprove?(c.audience==='public'?'Unverified':c.audience==='private'?'Private':'Unlisted'):'Reviewable','badge');
  row.append(inp,details,badge);els.source.append(row);
  inp.addEventListener('change',()=>{if(inp.checked && canApprove && els.enabled.checked) grants.set(c.id,{clipId:c.id,ownerId:owner,revision:c.revision,allowTopPicks:true,audience:'public'});else grants.delete(c.id);render()});
}
els.enabled.addEventListener('change',()=>{if(!els.enabled.checked){grants.clear();for(const inp of els.source.querySelectorAll('input'))inp.checked=false}render()});
els.cadence.addEventListener('change',render);els.limit.addEventListener('change',render);
render();
