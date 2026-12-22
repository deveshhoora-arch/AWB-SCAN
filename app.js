const $=id=>document.getElementById(id);
const say=t=>$('msg').textContent=t;
let cfg=JSON.parse(sessionStorage.getItem('cfg')||'{}'), current='', data=null, file=null;
let queue=JSON.parse(localStorage.getItem('dispatchQueue')||'[]');
const saveQ=()=>localStorage.setItem('dispatchQueue',JSON.stringify(queue));
async function api(action,extra={}){
  if(!cfg.url||!cfg.key)throw Error('Connect in settings first.');
  const r=await fetch(cfg.url,{method:'POST',body:JSON.stringify({action,key:cfg.key,manifest:current,...extra})});
  const j=await r.json();if(!j.ok)throw Error(j.error||'Request failed');return j;
}
async function manifests(){
  const j=await api('manifests'), old=current;
  $('man').replaceChildren(new Option('Select manifest',''));
  j.manifests.forEach(m=>$('man').add(new Option(m.id+' · '+m.courier+' · '+m.state,m.id)));
  $('man').value=old;
}
async function load(){
  if(!current){data=null;$('active').hidden=$('handover').hidden=true;return}
  const j=await api('list');if(j.manifest!==current)return;
  data=j;render();
}
function render(){
  if(!data)return;
  const done=data.rows.filter(r=>r.scanned), left=data.rows.filter(r=>!r.scanned);
  $('active').hidden=false;$('handover').hidden=data.state!=='Open';
  $('scanArea').hidden=data.state!=='Open';
  $('title').textContent=data.manifest+' · '+data.courier+' · '+data.state;
  $('total').textContent=data.rows.length;$('done').textContent=done.length;$('left').textContent=left.length;
  for(const [id,rs] of [['pending',left],['scanned',done]]){
    $(id).replaceChildren(...rs.map(r=>{const li=document.createElement('li');li.textContent=r.awb+(r.time?' · '+new Date(r.time).toLocaleString():'');return li}));
  }
  $('final').hidden=!data.finalUrl;if(data.finalUrl)$('final').href=data.finalUrl;
}
$('url').value=cfg.url||'';$('key').value=cfg.key||'';$('setup').open=!cfg.url;
$('connect').onclick=async()=>{try{
  const url=$('url').value.trim();if(!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(url))throw Error('Enter the deployed /exec URL.');
  cfg={url,key:$('key').value};await manifests();sessionStorage.setItem('cfg',JSON.stringify(cfg));$('setup').open=false;say('Connected.');
}catch(e){say(e.message)}};
$('refresh').onclick=()=>manifests().catch(e=>say(e.message));
$('man').onchange=async()=>{await stop();current=$('man').value;data=null;$('active').hidden=$('handover').hidden=true;clearSig();$('ack').checked=false;$('final').hidden=true;
  try{await load();say('Manifest selected.')}catch(e){say(e.message)}};
async function pdfDoc(bytes){
  if(!window.pdfjsLib)throw Error('PDF library unavailable');
  pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  return pdfjsLib.getDocument({data:bytes,isEvalSupported:false}).promise;
}
async function read(file){
  const pdf=await pdfDoc(await file.arrayBuffer());let text='',awbs=[],col=null;
  for(let n=1;n<=pdf.numPages;n++){
    const items=(await(await pdf.getPage(n)).getTextContent()).items;
    text+=items.map(i=>i.str).join(' ')+' ';
    const mid=i=>i.transform[4]+i.width/2;
    const head=items.find(i=>/^\s*awb\s*(no|number)?\.?\s*$/i.test(i.str));
    if(head)col=mid(head);
    if(col!==null)for(const i of items){
      const m=Math.abs(mid(i)-col)<55&&i.str.match(/\b(?=[A-Z0-9]*\d{6})[A-Z0-9]{8,22}\b/i);
      if(m)awbs.push(m[0]);
    }
  }
  return {awbs:[...new Set(awbs)],id:(text.match(/Manifest ID\s*:?\s*([A-Z0-9-]+)/i)||[])[1]||'',
    courier:(text.match(/Courier\s*:\s*([A-Za-z ]+?)(?=\s{2,}|\s+(?:Manifest|Seller|Date)|$)/i)||[])[1]||'',
    count:(text.match(/Total shipments to dispatch\s*:?\s*(\d+)/i)||[])[1]};
}
const b64=bytes=>{let s='';const b=new Uint8Array(bytes);for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192));return btoa(s)};
$('file').onchange=async()=>{file=$('file').files[0];if(!file)return;
  try{const r=await read(file);$('mid').value=r.id;$('courier').value=r.courier.trim();$('awbs').value=r.awbs.join('\n');
    say('Extracted '+r.awbs.length+' AWBs'+(r.count?' of '+r.count+' expected':'')+'. Review all fields before saving.');
  }catch(e){say('PDF extraction failed: '+e.message)}};
$('upload').onclick=async()=>{try{
  const manifest=$('mid').value.trim(),courier=$('courier').value.trim(),awbs=$('awbs').value.trim().split(/\s+/).filter(Boolean);
  if(!file||!manifest||!courier||!awbs.length)throw Error('PDF, manifest ID, courier and AWBs are required.');
  await api('upload',{manifest,courier,awbs,pdf:b64(await file.arrayBuffer())});
  current=manifest;await manifests();await load();say('Manifest saved.');
}catch(e){say(e.message)}};
let flushing=false;
async function flush(){
  if(flushing)return;flushing=true;
  try{while(queue.length){const q=queue[0];await api('scan',{manifest:q.manifest,awb:q.awb,time:q.time});queue.shift();saveQ()}
    if(current)await load();
  }catch(e){say('Queue retained for retry: '+e.message)}finally{flushing=false}
}
function scan(v){
  const awb=v.trim();if(!data||data.state!=='Open'||!awb)return;
  const r=data.rows.find(x=>x.awb===awb);
  if(!r){say('Invalid AWB for this manifest: '+awb);return}
  if(r.scanned||queue.some(q=>q.manifest===current&&q.awb===awb)){say('Duplicate scan: '+awb);return}
  queue.push({manifest:current,awb,time:new Date().toISOString()});saveQ();r.scanned=true;r.time=new Date().toISOString();render();say('Queued '+awb);flush();
}
$('scan').onclick=()=>{scan($('code').value);$('code').value=''};
$('code').onkeydown=e=>{if(e.key==='Enter')$('scan').click()};
$('retry').onclick=flush;window.addEventListener('online',flush);
let scanner=null,running=false,last='',lastAt=0;
async function stop(){if(running){try{await scanner.stop()}catch(e){}running=false}$('camera').textContent='Start camera'}
$('camera').onclick=async()=>{if(running)return stop();
  try{scanner=scanner||new Html5Qrcode('reader');await scanner.start({facingMode:'environment'},{fps:10},
    t=>{const now=Date.now();if(t!==last||now-lastAt>3000)scan(t);last=t;lastAt=now},()=>{});
    running=true;$('camera').textContent='Stop camera';
  }catch(e){say('Camera unavailable. Use manual entry.')}};
const canvas=$('sig'),ctx=canvas.getContext('2d');let drawing=false,signed=false;
function clearSig(){ctx.clearRect(0,0,canvas.width,canvas.height);signed=false;drawing=false}
function point(e){const r=canvas.getBoundingClientRect();return [(e.clientX-r.left)*canvas.width/r.width,(e.clientY-r.top)*canvas.height/r.height]}
canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);drawing=true;ctx.beginPath();ctx.moveTo(...point(e));ctx.lineWidth=4;ctx.lineCap='round';ctx.strokeStyle='#13233d'};
canvas.onpointermove=e=>{if(drawing){ctx.lineTo(...point(e));ctx.stroke();signed=true}};
canvas.onpointerup=canvas.onpointercancel=()=>drawing=false;$('clear').onclick=clearSig;
async function signedPdf(snapshot, when, signature){
  const original=await api('original');
  const bytes=Uint8Array.from(atob(original.pdf),c=>c.charCodeAt(0));
  const doc=await PDFLib.PDFDocument.load(bytes);
  const parsed=await pdfDoc(bytes.slice());
  const font=await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  const img=await doc.embedPng(signature);
  let marked=new Set(),footer=null;
  for(let n=0;n<parsed.numPages;n++){
    const p=await parsed.getPage(n+1),items=(await p.getTextContent()).items;
    const page=doc.getPage(n);
    for(const item of items){
      const text=item.str.trim(),row=snapshot.rows.find(r=>r.awb===text);
      if(row&&!marked.has(row.awb)){
        // Draw a small status mark just to the left of the AWB text.
        const x=item.transform[4]-9,y=item.transform[5]+2;
        const color=row.scanned?PDFLib.rgb(0,.45,.22):PDFLib.rgb(.75,.1,.1);
        if(x>4){
          if(row.scanned){
            page.drawLine({start:{x,y:y+2},end:{x:x+3,y:y-1},thickness:1,color});
            page.drawLine({start:{x:x+3,y:y-1},end:{x:x+8,y:y+6},thickness:1,color});
          }else page.drawText('X',{x,y,size:7,font,color});
          marked.add(row.awb);
        }
      }
    }
    const label=items.find(i=>/^FE Signature\s*:?$/i.test(i.str.trim()));
    if(label)footer={page,items,label};
  }
  // A signature can be placed in a clearly empty area after its label.
  let placed=false;
  if(footer){
    const {page,items,label}=footer,x=label.transform[4]+label.width+5,y=label.transform[5]-10;
    const w=Math.min(90,page.getWidth()-x-5),h=28;
    const collision=items.some(i=>i!==label&&i.str.trim()&&i.transform[4]<x+w&&i.transform[4]+i.width>x&&i.transform[5]>y&&i.transform[5]<y+h);
    if(w>45&&y>0&&!collision){page.drawImage(img,{x,y,width:w,height:h});placed=true}
  }
  // Keep the original pages intact when the template has no safe space.
  const receipt=doc.addPage([595,842]);
  let y=790;
  function line(s,size=12){const safe=String(s).replace(/[^\x20-\x7E]/g,'?');receipt.drawText(safe.slice(0,90),{x:40,y,size,font});y-=size+10}
  line('Courier handover confirmation',18);line('Manifest: '+snapshot.manifest);
  line('Courier: '+snapshot.courier);line('Pickup: '+when.toISOString());
  line('Total picked: '+snapshot.rows.filter(r=>r.scanned).length+' / '+snapshot.rows.length);
  line('FE name: '+$('fe').value.trim());line('FE phone: '+$('phone').value.trim());
  line('Pending: '+snapshot.rows.filter(r=>!r.scanned).length);
  line(placed?'FE signature also placed on manifest.':'FE signature');
  receipt.drawImage(img,{x:40,y:y-65,width:195,height:65});
  return b64(await doc.save());
}
$('complete').onclick=async()=>{
  if(!data||data.state!=='Open')return;
  const feName=$('fe').value.trim(),phone=$('phone').value.trim();
  if(!feName||!/^\+?[0-9 ()-]{7,20}$/.test(phone)||!signed)return say('Enter FE name, valid phone and signature.');
  if(flushing||queue.some(q=>q.manifest===current))return say('Sync queued scans before handover.');
  $('complete').disabled=true;
  try{
    await load();
    const pending=data.rows.filter(r=>!r.scanned).map(r=>r.awb);
    if(pending.length&&!$('ack').checked)throw Error('Acknowledge pending parcels before signing.');
    const when=new Date(),signature=canvas.toDataURL('image/png');
    say('Preparing signed PDF…');
    const pdf=await signedPdf(data,when,signature);
    await api('complete',{feName,phone,signature,pdf,pending,ack:$('ack').checked});
    clearSig();await load();await manifests();say('Handover completed and archived.');
  }catch(e){say(e.message)}finally{$('complete').disabled=false}
};
setInterval(()=>{if(current&&data?.state==='Open'&&!flushing&&!queue.some(q=>q.manifest===current))load().catch(()=>{})},30000);
if(cfg.url)manifests().catch(e=>say(e.message));
if(queue.length)flush();
