import * as T from './Three.js';
import {request} from './WorkspaceFS.js';

async function load(path){
  const manager=new T.LoadingManager();
  manager.setURLModifier(url=>{
    if(!/^(data:|blob:)/i.test(url)) throw Error('Este modelo precisa de recursos externos. Use um GLB incorporado.');
    return url;
  });
  let bytes,offset=0;
  do {
    const {size,chunk}=await request('pacotes/modelo?offset='+offset,path);
    bytes??=new Uint8Array(size);
    const raw=atob(chunk);
    if(!raw.length||size!==bytes.length)throw Error('Modelo incompleto.');
    for(let i=0;i<raw.length;i++)bytes[offset++]=raw.charCodeAt(i);
  } while(offset<bytes.length);
  const ext=path.split('.').pop().toLowerCase(), data=bytes.buffer;
  const loaders={glb:T.GLTFLoader,gltf:T.GLTFLoader,obj:T.OBJLoader,stl:T.STLLoader,ply:T.PLYLoader,
    fbx:T.FBXLoader,dae:T.ColladaLoader,'3ds':T.TDSLoader,'3mf':T.ThreeMFLoader,amf:T.AMFLoader,
    vtk:T.VTKLoader,xyz:T.XYZLoader,pcd:T.PCDLoader,usdz:T.USDLoader,gcode:T.GCodeLoader,
    wrl:T.VRMLLoader,lwo:T.LWOLoader,md2:T.MD2Loader,vox:T.VOXLoader};
  const loader=new loaders[ext](manager);
  const asset=loader.parseAsync && ['glb','gltf'].includes(ext)?await loader.parseAsync(data,''):
    loader.parse(['obj','dae','wrl','gcode'].includes(ext)?new TextDecoder().decode(data):data,'');
  let model=asset.scene || asset;
  if(ext==='vox')model=new T.Group().add(...asset.map(x=>new T.VOXMesh(x)));
  if(ext==='lwo')model=new T.Group().add(...asset.meshes);
  if(model.isBufferGeometry){
    const vertexColors=!!model.attributes.color;
    if(ext==='xyz'||(ext==='ply'&&!model.index&&!model.attributes.normal))model=new T.Points(model,new T.PointsMaterial({vertexColors,size:.02}));
    else {
      if(!model.attributes.normal)model.computeVertexNormals();
      model=new T.Mesh(model,new T.MeshStandardMaterial({vertexColors,side:T.DoubleSide}));
    }
  }
  return {model,clips:asset.animations || model.animations || []};
}

async function viewer(path) {
  const {model,clips}=await load(path);
  const bounds=new T.Box3().setFromObject(model),center=bounds.getCenter(new T.Vector3());
  const radius=bounds.getSize(new T.Vector3()).length()/2;
  if(!Number.isFinite(radius)||!radius)throw Error('Modelo sem geometria visível.');
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(38,1,radius/1000,radius*100);
  scene.background=new T.Color(0x252937);
  const sun=new T.DirectionalLight(0xffffff,2.4);
  sun.position.set(3,5,4);
  scene.add(model,sun,new T.HemisphereLight(0xffffff,0xadbaf3,1.8));
  camera.position.copy(center).add(new T.Vector3(1,.65,1.6).normalize().multiplyScalar(radius*3.35));
  camera.lookAt(center);
  const canvas=document.createElement('canvas');
  const context=canvas.getContext('webgl2',{antialias:true,preserveDrawingBuffer:true});
  const renderer=context?new T.WebGLRenderer({canvas,context}):new T.SVGRenderer();
  renderer.setSize(640,640);
  const el=renderer.domElement;
  el.style.cssText='width:100%;height:100%;display:block;touch-action:none';
  const mixer=new T.AnimationMixer(model);
  function play(i){mixer.stopAllAction();if(clips[i])mixer.clipAction(clips[i]).play();}
  function draw(dt=0){mixer.update(dt);renderer.render(scene,camera);}
  async function save(){
    draw();
    if(!context){
      canvas.width=canvas.height=640;
      const ctx=canvas.getContext('2d'),img=new Image();
      const copy=el.cloneNode(true);
      copy.removeAttribute('style');
      img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(copy));
      await img.decode();
      ctx.fillStyle='#252937';ctx.fillRect(0,0,640,640);ctx.drawImage(img,0,0);
    }
    await request('pacotes/capa','',{path,jpeg:canvas.toDataURL('image/jpeg',.92).split(',')[1]});
  }
  function close(){
    mixer.stopAllAction();
    scene.traverse(x=>{x.geometry?.dispose();for(const m of [x.material].flat())if(m){
      for(const v of Object.values(m))if(v?.isTexture)v.dispose();m.dispose();
    }});
    renderer.dispose?.();renderer.forceContextLoss?.();el.remove();
  }
  return {camera,center,el,clips,play,draw,save,close};
}

export async function generate(path){
  const v=await viewer(path);
  try{await v.save();}finally{v.close();}
}

export async function mount(path,slide,panel,signal,refresh){
  panel.textContent='Preparando modelo…';
  const v=await viewer(path);
  if(signal.aborted||!panel.isConnected){v.close();return;}
  slide.replaceChildren(v.el);
  for(const event of ['pointerdown','click','wheel'])v.el.addEventListener(event,e=>e.stopPropagation());
  const orbit=new T.OrbitControls(v.camera,v.el);
  orbit.target.copy(v.center);orbit.update();orbit.saveState();
  panel.replaceChildren();
  function button(label,action){
    const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=action;panel.append(b);return b;
  }
  let playing=v.clips.length>0;
  if(playing){
    const select=document.createElement('select');
    select.setAttribute('aria-label','Animação');
    v.clips.forEach((clip,i)=>select.add(new Option(clip.name||'Animação '+(i+1),i)));
    panel.append(select);
    select.onchange=()=>{v.play(+select.value);playing=true;toggle.textContent='Pausar';};
    const toggle=button('Pausar',()=>{playing=!playing;toggle.textContent=playing?'Pausar':'Continuar';});
    v.play(0);
  }
  button('Redefinir câmera',()=>orbit.reset());
  const save=button('Salvar capa',async()=>{
    save.disabled=true;
    try{await v.save();if(!signal.aborted)refresh();}
    catch(e){save.disabled=false;save.textContent='Tentar novamente';save.title=e.message;}
  });
  const hint=document.createElement('small');hint.textContent='Arraste para girar · Roda para zoom · Botão direito para mover';panel.append(hint);
  let id,last=0,dirty=true;
  orbit.addEventListener('change',()=>dirty=true);
  function tick(now){
    if(signal.aborted||!panel.isConnected){orbit.dispose();v.close();return;}
    if(dirty||playing&&now-last>32){v.draw(playing?Math.min((now-last)/1000,.1):0);dirty=false;last=now;}
    id=requestAnimationFrame(tick);
  }
  tick(performance.now());
}
