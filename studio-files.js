// Workspace writes originate in the file manager and use its normal API.
const desktop='http://127.0.0.1:8000';
window.addEventListener('message',async event=>{
  if(event.source!==parent||event.origin!==desktop)return;
  if(event.data?.type==='studio:documento' && event.ports.length===1){
    const port=event.ports[0];
    try{
      const {route,path,body}=event.data;
      const isText=name=>typeof name==='string' && !name.startsWith('.') &&
        !/[\\/\x00-\x1f]/.test(name) && /\.txt$/i.test(name);
      const isDocument=value=>typeof value==='string' && value.startsWith('Documents/') && isText(value.slice(10));
      const url=new URL('/api/apps/service-workspace.files/'+encodeURIComponent(route),desktop);
      const options={credentials:'include',cache:'no-store'};
      if(route==='pastas' && path==='Documents' && !body || ['item','conteudo'].includes(route) && isDocument(path) && !body){
        url.searchParams.set('path',path);
      }else{
        const create=route==='operacoes' && body?.action==='create' && body.path==='Documents' && isText(body.name);
        const edit=route==='edit' && isDocument(body?.path);
        if(!(create||edit) || typeof body.content!=='string' || new TextEncoder().encode(body.content).length>3145728)
          throw Error('Operação fora de Documentos.');
        Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      }
      const response=await fetch(url,options);
      if(!response.ok)throw Error('Documentos · HTTP '+response.status);
      const value=await response.json();
      port.postMessage({value:route==='pastas'?value.filter(entry=>entry.type==='file' && isText(entry.name)):value});
    }catch(error){port.postMessage({error:error.message});}finally{port.close();}
    return;
  }
  if(event.data?.type==='studio:playlist'&&event.ports[0]){
    const {route,method,body}=event.data,port=event.ports[0];
    try{
      if(!((route==='playlists'&&method==='POST')||(/^playlists\/\d+$/.test(route)&&['PUT','DELETE'].includes(method))))throw Error('Operação inválida');
      const res=await fetch(desktop+'/api/apps/service-workspace.files/musica/'+route,{method,credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify(body??null)});
      if(!res.ok)throw Error('Playlist · HTTP '+res.status);
      port.postMessage({value:await res.json()});
    }catch(error){port.postMessage({error:error.message});}finally{port.close();}
    return;
  }
  const {id,project,content,revision,nodeId,artifact,layoutPath,directoryPath,moveTo,sourceFile,artifactDirs=[]}=event.data||{};
  if(typeof project!=='string'||!/^[\p{L}][\p{L}\p{N} _-]{0,47}$/u.test(project)||typeof content!=='string'||new TextEncoder().encode(content).length>3*1024*1024)return;
  if(nodeId!==undefined&&!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(nodeId))return;
  if(artifact!==undefined&&(!/^(?:index\.html|player\.css|(?:components|actions|main|designer|eventos|propriedades|servico|barramento|EventBus|player|capas|audio-api)\.js|event-[a-f0-9-]{36}\.js|endpoints\.json|requirements\.txt|(?:app|routes|schemas|database|models|repository|biblioteca)\.py)$/.test(artifact)||nodeId))return;
  if(!Array.isArray(artifactDirs)||artifactDirs.length>10||artifactDirs.some(p=>typeof p!=='string'||!/^([\p{L}\p{N} _-]{1,48})$/u.test(p)))return;
  if(sourceFile!==undefined&&(!['projeto.json','designer.js','eventos.js','propriedades.js','servico.js','barramento.js','EventBus.js','app.py','routes.py','schemas.py','models.py','database.py','repository.py','biblioteca.py','player.js','player.css','capas.js','audio-api.js'].includes(sourceFile)||nodeId||artifact||layoutPath||directoryPath))return;
  if(sourceFile==='projeto.json'&&artifactDirs.length)return;
  if(sourceFile?.endsWith('.py')&&!(artifactDirs.length===1&&artifactDirs[0]==='backend'))return;
  const segments=(directoryPath||layoutPath||'').split('/');
  if((directoryPath||layoutPath)&&(segments.length>10||segments.some(part=>!part||part.length>70||!/^([\p{L}\p{N} _-]+)(\.studio\.json)?$/u.test(part))||layoutPath&&!layoutPath.endsWith('.studio.json')))return;
  const name=sourceFile|| (layoutPath?segments.pop():artifact?artifact:nodeId?nodeId+'.js':project+'.studio.json');
  let folder='Projects';
  try{
    if(nodeId||artifact||sourceFile||layoutPath||directoryPath){
      for(const part of (sourceFile==='projeto.json'?[project]:sourceFile?[project,'src',...artifactDirs]:layoutPath||directoryPath?[project,'layouts',...segments]:artifact?[project,'dist',...artifactDirs]:[project,'events'])){
        const listing=await fetch(desktop+'/api/apps/service-workspace.files/pastas?'+new URLSearchParams({path:folder}),{credentials:'include',cache:'no-store'});
        if(!listing.ok)throw Error('Saci · HTTP '+listing.status);
        if(!(await listing.json()).some(f=>f.name===part&&f.type==='dir')){
          const made=await fetch(desktop+'/api/apps/service-workspace.files/operacoes',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'mkdir',path:folder,name:part})});
          if(!made.ok)throw Error('Pasta do projeto · HTTP '+made.status);
        }
        folder+='/'+part;
      }
    }
    if(moveTo!==undefined){
      const dest=moveTo?moveTo.split('/'):[];
      if(!layoutPath||dest.length>8||dest.some(p=>!p||!/^([\p{L}\p{N} _-]+)$/u.test(p)))throw Error('Destino inválido');
      // A posição do formulário na árvore pode mudar sem recriar seus módulos editados.
      const path=folder+'/'+name;
      const query=new URLSearchParams({path});
      const read=async route=>{
        const response=await fetch(desktop+'/api/apps/service-workspace.files/'+route+'?'+query,{credentials:'include',cache:'no-store'});
        if(!response.ok)throw Error('Leitura do formulário · HTTP '+response.status);
        return response.json();
      };
      const item=await read('item');
      const layout=JSON.parse((await read('conteudo')).content);
      if(!layout.sourceLayout){
        layout.sourceLayout=layoutPath;
        const update=await fetch(desktop+'/api/apps/service-workspace.files/edit',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({path,content:JSON.stringify(layout,null,2),expected_size:item.size,expected_mtime:item.mtime})});
        if(!update.ok)throw Error('Atualização do formulário · HTTP '+update.status);
      }
      const response=await fetch(desktop+'/api/apps/service-workspace.files/operacoes',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'move',path:folder+'/'+name,destination:['Projects',project,'layouts',...dest].join('/')})});
      if(!response.ok)throw Error('Mover formulário · HTTP '+response.status);
      parent.postMessage({type:'studio:saved',id},desktop);return;
    }
    if(directoryPath){parent.postMessage({type:'studio:saved',id},desktop);return;}
    const path=folder+'/'+name;
    const route=revision?'edit':'operacoes';
    const body=revision?{path,content,expected_size:revision.size,expected_mtime:revision.mtime}:{action:'create',path:folder,name,content};
    const response=await fetch(desktop+'/api/apps/service-workspace.files/'+route,{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok)throw Error('Saci · HTTP '+response.status);
    parent.postMessage({type:'studio:saved',id},desktop);
  }catch(error){parent.postMessage({type:'studio:saved',id,error:error.message},desktop);}
});
parent.postMessage({type:'studio:ready'},desktop);
