import {workspaceFS} from './WorkspaceFS.js';
import {gutenbergCover} from './BookCatalog.js';
import {workspaceMedia} from '/paje-ui/js/core/WorkspaceMedia.js';

// ID3v2.3/2.4 APIC. Never fetch the full track for the preview.
async function embedded(entry,signal){
  if(!/\.mp3$/i.test(entry.name)||entry.path.startsWith('@'))return;
  const res=await fetch(workspaceMedia(entry.path),{credentials:'include',signal,headers:{Range:'bytes=0-524287'}});
  if(res.status!==206){await res.body?.cancel();return;}
  const bytes=new Uint8Array(await res.arrayBuffer());
  const id=i=>String.fromCharCode(...bytes.subarray(i,i+4));
  if(!['ID3\x03','ID3\x04'].includes(id(0))||bytes.length<20)return;
  const size=(p,sync)=>bytes.slice(p,p+4).reduce((s,x)=>s*(sync?128:256)+x,0);
  const end=Math.min(bytes.length,10+size(6,true));
  for(let p=10;p+10<=end;){
    const n=size(p+4,bytes[3]===4),next=p+10+n;
    if(!n||next>end)break;
    if(id(p)==='APIC'){
      for(let i=p+10;i+4<next;i++){
        const type=bytes[i]===255&&bytes[i+1]===216&&bytes[i+2]===255?'jpeg':bytes[i]===137&&id(i+1).startsWith('PNG')?'png':null;
        if(type)return new Promise(resolve=>{
          const reader=new FileReader();
          reader.onloadend=()=>resolve(reader.result);
          reader.readAsDataURL(new Blob([bytes.slice(i,next)],{type:'image/'+type}));
        });
      }
    }
    p=next;
  }
}

const cache=new Map();
export async function artwork(entry,audio,signal){
  if(entry.coverFile) return artwork(entry.coverFile,false,signal);
  if(entry.bundle) entry=entry.bundle.main;
  const key=JSON.stringify([entry.path,entry.mtime,entry.size]);
  if(cache.has(key))return cache.get(key);
  let src=entry.src;
  const gutenberg = /^Books\/Gutenberg\/(\d+)\/livro\.epub$/i.exec(entry.path);
  if (gutenberg) {
    src = await gutenbergCover({ id: Number(gutenberg[1]), path: entry.path }, signal) || src;
  } else if(!entry.path.startsWith('@')){
    const url=new URL('/api/apps/service-workspace.files/miniatura',location.href);
    if(url.protocol==='http:')url.port=location.port==='8766'?'8765':'8000';
    url.searchParams.set('path',entry.path);
    const res=await fetch(url,{credentials:'include',signal});
    if(res.ok&&res.status!==204&&/^(image\/jpeg|application\/octet-stream)/i.test(res.headers.get('content-type')||'')){
      const blob=await res.blob();
      const magic=new Uint8Array(await blob.slice(0,3).arrayBuffer());
      if(blob.size>2*1024*1024||magic[0]!==255||magic[1]!==216||magic[2]!==255)return;
      src=await new Promise(resolve=>{
        const reader=new FileReader();
        reader.onloadend=()=>resolve(reader.result);
        reader.readAsDataURL(blob.slice(0,blob.size,'image/jpeg'));
      });
    }else if(!src&&res.status!==204){
      src=audio?await embedded(entry,signal):isPhoto(entry)?(await workspaceFS.preview(entry.path)).src:null;
    }
  }
  if(!src||!/^data:image\/(png|jpeg|gif|webp);base64,/i.test(src))return;
  const image=new Image();
  image.src=src;
  await image.decode();
  if(signal.aborted)return;
  const canvas=document.createElement('canvas');
  const scale=Math.min(1,640/Math.max(image.width,image.height));
  canvas.width=Math.max(1,Math.round(image.width*scale));
  canvas.height=Math.max(1,Math.round(image.height*scale));
  canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
  if(cache.size>=24)cache.delete(cache.keys().next().value);
  const url=canvas.toDataURL('image/webp',.88);
  cache.set(key,url);
  return url;
}

function isPhoto(entry){return /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(entry.name);}
export function prepareGallery(body,entries){
  const controller=new AbortController();
  const {signal}=controller;
  const queue=[];
  let busy=0;
  async function process(){
    while(!signal.aborted&&queue.length&&busy<2){
      const item=queue.shift(),entry=entries[Number(item.dataset.index)];
      if(!entry||!item.isConnected)continue;
      busy++;
      try{
        const src=await artwork(entry,/\.(mp3|flac|m4a|ogg|wav|opus)$/i.test(entry.name),signal);
        if(!src||signal.aborted||!item.isConnected)continue;
        const img=new Image();img.src=src;img.alt='';img.className='saci-thumb-img';
        const thumb=item.querySelector('.saci-tile-thumb');
        if(thumb) (thumb.querySelector('img,paje-symbol') || thumb.firstElementChild)?.replaceWith(img);
      }catch{/* The MIME icon stays available for unsupported media. */}
      finally{busy--;}
    }
  }
  const observer=new IntersectionObserver(records=>{
    for(const r of records)if(r.isIntersecting){
      observer.unobserve(r.target);queue.push(r.target);
    }
    process();process();
  },{root:body,rootMargin:'120px'});
  for(const el of body.querySelectorAll('.saci-item[data-index]')){
    const entry=entries[Number(el.dataset.index)];
    if(entry?.bundle || entry&&/\.(png|jpe?g|webp|gif|bmp|avif|tiff?|mp3|flac|m4a|ogg|wav|aac|opus|mp4|m4v|mov|webm|avi|mkv|ogv|epub)$/i.test(entry.name))observer.observe(el);
  }
  return ()=>{controller.abort();observer.disconnect();};
}
