let loading;
function monacoEditor(){
  if(window.monaco?.editor)return Promise.resolve(window.monaco);
  return loading??=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='/vendor/vs/loader.js';
    script.onerror=reject;
    script.onload=()=>{
      window.require.config({paths:{vs:'/vendor/vs'}});
      window.require(['vs/editor/editor.main'],()=>resolve(window.monaco),reject);
    };
    document.head.append(script);
  });
}
export async function documentPreview(host,text){
  const fallback=document.createElement('pre');
  fallback.className='saci-preview-code';fallback.textContent=text;
  host.append(fallback);
  try{
    const monaco=await monacoEditor();
    if(!host.isConnected)return;
    const box=document.createElement('div');
    box.style.cssText='width:100%;height:clamp(200px,38vh,480px);text-align:left;overflow:hidden';
    host.prepend(box);
    const editor=monaco.editor.create(box,{value:text,language:'plaintext',readOnly:true,domReadOnly:true,
      theme:document.documentElement.dataset.theme==='light'?'vs':'vs-dark',wordWrap:'on',automaticLayout:true,
      lineNumbers:'off',glyphMargin:false,folding:false,minimap:{enabled:false},scrollBeyondLastLine:false});
    fallback.remove();
    return ()=>{const model=editor.getModel();editor.dispose();model?.dispose()};
  }catch{ if(host.isConnected)host.replaceChildren(fallback) }
}
