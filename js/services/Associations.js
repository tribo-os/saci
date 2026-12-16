const shell=location.protocol==='https:'?'https://'+location.hostname+':8445':'http://127.0.0.1:8000';
const icons=new Map();
export const associatedIcon=ext=>icons.get(ext);
export function fileRequest(path){
  return new Promise((resolve,reject)=>{
    if(parent===window)return reject(Error('Abra o Saci pelo desktop do Tribo.'));
    const {port1,port2}=new MessageChannel();
    const timer=setTimeout(()=>{port1.close();reject(Error('O desktop não respondeu.'))},20000);
    port1.onmessage=({data})=>{
      clearTimeout(timer);port1.close();
      if(data.error)reject(Error(data.error));else resolve(data);
    };
    parent.postMessage({type:'tribo:file-request',path},shell,[port2]);
  });
}
export function bindAssociations(refresh){
  const sync=async()=>{
    try{
      const {types}=await fileRequest();
      icons.clear();
      for(const info of Object.values(types)){
        if(/^mime-[a-z0-9-]+$/.test(info.icon))for(const ext of info.extensions)icons.set(ext,info.icon);
      }
      await refresh();
    }catch(e){console.warn('Saci · MIME',e.message)}
  };
  window.addEventListener('message',e=>{
    if(e.origin===shell&&e.source===parent&&e.data?.type==='tribo:associations-changed')sync();
  });
  sync();
}
