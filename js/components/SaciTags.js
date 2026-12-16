import {globalEventBus as bus} from '../../../../paje-ui/js/core/EventBus.js';
import {workspaceFS as fs} from '../services/WorkspaceFS.js';
import {escapeHtml as esc} from '../services/Formatters.js';
import {SaciDialog} from './SaciDialog.js';

const dot=t=>'<i class="tag-point" style="background:'+(/^#[a-f0-9]{6}$/i.test(t.color)?t.color:'#888')+'"></i>';
const prefix={all_of:'',any_of:'|',exclude:'-'};
const query=filters=>Object.entries(filters).map(([name,mode])=>prefix[mode]+name).join(',');
const palette=['#ED8642','#E65966','#BD74E8','#7085EB','#359FDD','#19AE95','#87B449','#EAB542'];

class SaciTags extends HTMLElement {
  connectedCallback(){
    this.tags=[];this.groups=[];
    this.off=[bus.on('saci:tags-panel',entry=>this.open(entry)),bus.on('saci:navigate',()=>this.hidden=true),
      bus.on('tribo:tags-changed',event=>event?.source!==this&&this.load().catch(e=>this.error(e)))];
    this.ready=()=>{const b=document.querySelector('#manage-tags');if(b)b.onclick=()=>this.open();this.load().catch(e=>this.error(e));};
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',this.ready,{once:true});
    else queueMicrotask(this.ready);
  }
  disconnectedCallback(){this.off.forEach(f=>f());document.removeEventListener('DOMContentLoaded',this.ready);}
  error(e){const el=this.querySelector('[role=alert]');if(el)el.textContent=e.message;}
  async load(){
    const id=this.seq=(this.seq||0)+1;
    const data=await Promise.all([fs.catalogTags(),fs.collections()]);
    if(id!==this.seq)return;
    [this.tags,this.groups]=data;
    const order=['Projetos','Áreas','Recursos','Arquivado'];
    const roots=this.tags.filter(t=>!t.parent);
    roots.sort((a,b)=>(order.indexOf(a.name)>>>0)-(order.indexOf(b.name)>>>0));
    const flat=[],stack=roots.reverse().map(t=>[t,0]);
    while(stack.length){
      const [tag,depth]=stack.pop();
      tag.depth=depth;
      flat.push(tag);
      for(const child of this.tags.filter(t=>t.parent===tag.name).reverse())stack.push([child,depth+1]);
    }
    this.tags=flat;
    const box=document.querySelector('#tag-shortcuts');
    if(!box)return;
    document.querySelector('#manage-tags').onclick=()=>this.open();
    box.replaceChildren();
    const add=(item,isGroup)=>{
      const b=document.createElement('button');
      b.className='saci-place';
      b.innerHTML=(isGroup?'◇ ':dot(item))+'<span class="saci-place-label">'+esc(item.name)+'</span><small>'+(item.total??'')+'</small>';
      b.onclick=()=>this.filter(isGroup?query(item.filters):item.name);
      box.append(b);
    };
    this.tags.filter(t=>!t.parent||t.total).slice(0,8).forEach(t=>add(t,false));
    if(this.groups.length)box.insertAdjacentHTML('beforeend','<strong class="saci-section-header">Coleções</strong>');
    this.groups.forEach(g=>add(g,true));
  }
  filter(value){
    this.hidden=true;
    const input=document.querySelector('#saci-search-input');
    input.value=value?'tag:'+value:'';
    input.dispatchEvent(new Event('input',{bubbles:true}));
  }
  async open(entry){
    this.entry=entry;
    this.selected=new Set(entry?.tagStyles?.map(t=>t.name)??entry?.tags??[]);
    this.hidden=false;
    this.innerHTML='<p role="alert">Carregando etiquetas…</p><button>Voltar aos arquivos</button>';
    this.querySelector('button').onclick=()=>this.hidden=true;
    try{await this.load();this.render(entry?'apply':'tag');}catch(e){this.error(e);}
  }
  async save(fn,view){
    try{
      await fn();
      await this.load();
      bus.emit('saci:refresh');
      bus.emit('tribo:tags-changed',{source:this});
      if(view)this.render(view);else this.hidden=true;
    }catch(e){this.error(e);}
  }
  render(view,item){
    const bulk=this.entry?.tagPaths?.length>1;
    const group=view==='collection';
    const title=group?'Coleção':'Etiqueta';
    const btn=(id,label)=>'<button data-view="'+id+'" class="'+(id===view?'active':'')+'">'+label+'</button>';
    this.innerHTML='<header><h2>Etiquetas e coleções</h2><button id="back">Voltar aos arquivos</button></header><nav>'+btn('tag','Etiquetas')+btn('collection','Coleções')+(this.entry?btn('apply','Aplicar à seleção'):'')+'</nav><div class="grid"><div><input type="search" placeholder="Buscar etiquetas" aria-label="Buscar etiquetas"><div class="rows"></div></div><form></form></div><p role="alert"></p>';
    const $=s=>this.querySelector(s);
    if(view!=='apply'){
      const help=document.createElement('p');
      help.textContent=group?'Coleções são buscas salvas. O mesmo arquivo pode aparecer em várias delas sem criar cópias.':'Clique com o botão direito em um arquivo ou pasta e escolha Editar tags. Combine Contato e Profissional para usar a coleção Contatos profissionais.';
      if(!group&&!this.groups.some(g=>g.name==='Contatos profissionais'))help.textContent='Use Editar tags no menu de um arquivo ou pasta. Escolha uma etiqueta para buscar em todo o Workspace.';
      $('nav').after(help);
    }
    $('#back').onclick=()=>this.hidden=true;
    this.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>this.render(b.dataset.view));
    const form=$('form'),list=$('.rows');
    const rows=group?this.groups:this.tags;
    const controls=()=>{
      list.replaceChildren();
      for(const t of rows){
        const row=document.createElement('div');row.className='row';
        row.dataset.name=t.name.toLocaleLowerCase();
        if(t.depth)row.style.paddingInlineStart=Math.min(4,t.depth)*17+'px';
        const caption=dot(t)+esc(t.name);
        if(view==='apply'){
          row.innerHTML='<label class="check"><input type="checkbox">'+caption+'</label>';
          const box=row.querySelector('input');box.checked=this.selected.has(t.name);
          box.onchange=()=>box.checked?this.selected.add(t.name):this.selected.delete(t.name);
        }else{
          row.innerHTML='<button>'+ (group?'◇ '+esc(t.name):caption)+'</button><small>'+(group?Object.keys(t.filters).length+' filtros':t.total)+'</small><button>Editar</button>';
          row.firstChild.onclick=()=>this.filter(group?query(t.filters):t.name);
          row.lastChild.onclick=()=>this.render(view,t);
        }
        list.append(row);
      }
      if(!rows.length)list.textContent=group?'Nenhuma coleção salva.':'Crie sua primeira etiqueta.';
    };
    controls();
    const search=$('[type=search]');search.placeholder=group?'Buscar coleções':'Buscar etiquetas';
    search.oninput=()=>list.querySelectorAll('.row').forEach(r=>r.style.display=r.dataset.name.includes(search.value.toLocaleLowerCase())?'':'none');
    if(view==='apply'){
      const paths=this.entry.tagPaths||[this.entry.path];
      form.innerHTML='<h3>'+esc(bulk?paths.length+' itens selecionados':this.entry.name)+'</h3>'+(bulk?'<label>Operação<select><option value="add">Adicionar às existentes</option><option value="remove">Remover da seleção</option></select></label>':'<p>Marque as etiquetas que deseja manter neste item.</p>')+'<button class="primary">Aplicar etiquetas</button>';
      form.onsubmit=e=>{e.preventDefault();this.save(()=>fs.setTags(paths[0],[...this.selected],paths,bulk?form.querySelector('select').value:'replace'));};
      return;
    }
    form.innerHTML='<h3>'+(item?'Editar ':'Nova ')+title.toLowerCase()+'</h3><label>Nome<input name="label" required maxlength="64"></label>';
    const name=form.querySelector('input');name.value=item?.name??'';
    if(group){
      form.insertAdjacentHTML('beforeend','<p>Todos os critérios E devem coincidir. Entre os critérios OU, basta um. NÃO exclui itens.</p>');
      for(const t of this.tags){
        const line=document.createElement('label');line.className='check';
        line.innerHTML='<select><option value="">Ignorar</option><option value="all_of">E</option><option value="any_of">OU</option><option value="exclude">NÃO</option></select>'+dot(t)+esc(t.name);
        line.firstChild.value=item?.filters[t.name]??'';
        line.firstChild.dataset.tag=t.name;form.append(line);
      }
    }else{
      form.insertAdjacentHTML('beforeend','<label>Dentro de<select><option value="">Nível principal</option></select></label><label>Cor personalizada<input type="color"></label><div class="row colors"></div>');
      const parent=form.querySelector('select');
      for(const t of this.tags)if(t!==item)parent.add(new Option(t.name,t.name));
      parent.value=item?.parent??'';
      const color=$('[type=color]');color.value=item?.color??palette[0];
      for(const c of palette){
        const b=document.createElement('button');b.type='button';b.className='swatch';b.style.background=c;b.title=c;
        b.onclick=()=>color.value=c;$('.colors').append(b);
      }
    }
    form.insertAdjacentHTML('beforeend','<div class="actions"><button class="primary">Salvar</button>'+(item?'<button type="button" class="danger">Excluir</button><button type="button" class="new">Nova</button>':'')+'</div>');
    if(item){
      $('.new').onclick=()=>this.render(view);
      $('.danger').onclick=async()=>{
        if(await SaciDialog.confirm({title:'Excluir '+title.toLowerCase()+'?',message:'Os arquivos serão preservados.',confirmText:'Excluir',danger:true}))
          this.save(()=>fs.removeLabel(view,item.name),view);
      };
    }
    form.onsubmit=async e=>{
      e.preventDefault();
      const data={name:name.value.trim(),previous:item?.name};
      if(group){
        data.filters=Object.fromEntries([...form.querySelectorAll('select')].filter(s=>s.value).map(s=>[s.dataset.tag,s.value]));
        return this.save(()=>fs.saveCollection(data),view);
      }
      data.parent=form.querySelector('select').value||null;data.color=$('[type=color]').value;
      if(item&&this.tags.some(t=>t!==item&&t.name.toLowerCase()===data.name.toLowerCase())){
        if(!await SaciDialog.confirm({title:'Mesclar etiquetas?',message:'Os vínculos serão reunidos.',confirmText:'Mesclar'}))return;
        data.merge=true;
      }
      await this.save(()=>fs.defineTag(data),view);
    };
  }
}
customElements.define('saci-tags',SaciTags);
