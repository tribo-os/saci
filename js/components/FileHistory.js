export function showFiles(history, destination, paste, changed) {
  const dialog=document.createElement('dialog')
  dialog.className='saci-file-history'
  dialog.innerHTML='<header><strong>Histórico de arquivos e pastas</strong><button aria-label="Fechar">×</button></header><p></p><nav></nav><div role="group"></div><footer><button>Limpar histórico</button><button disabled>Colar seleção</button></footer>'
  const [close,clear,apply]=dialog.querySelectorAll('button')
  const list=dialog.querySelector('div')
  const selected=new Set()
  dialog.querySelector('p').textContent='Destino · '+(destination||'Workspace')
  close.onclick=()=>dialog.close()
  clear.onclick=()=>{ history.remove([...(history.current||[]),...history.items]);changed();dialog.close() }
  apply.onclick=()=>{ dialog.close();paste([...selected]) }
  dialog.onclose=()=>dialog.remove()
  const filters=['Todos','Pastas','Arquivos']
  const filter=index=>{
    for(const button of dialog.querySelectorAll('nav button')) button.setAttribute('aria-pressed',String(button.textContent===filters[index]))
    list.replaceChildren()
    for(const item of history.items){
      if(index && item.directory!==(index===1))continue
      const label=document.createElement('label')
      const check=document.createElement('input')
      check.type='checkbox'
      check.checked=selected.has(item)
      check.onchange=()=>{
        if(check.checked)selected.add(item)
        else selected.delete(item)
        apply.disabled=!selected.size
        apply.textContent='Colar seleção ('+selected.size+')'
      }
      const name=document.createElement('span')
      name.textContent=item.path
      const tag=document.createElement('small')
      tag.textContent=(item.directory?'Pasta':'Arquivo')+' · '+(item.mode==='cut'?'Mover':'Copiar')
      label.append(check,name,tag)
      list.append(label)
    }
    if(!list.childElementCount)list.textContent='Nenhum item nesta categoria.'
  }
  filters.forEach((text,index)=>{
    const button=document.createElement('button')
    button.textContent=text
    button.onclick=()=>filter(index)
    dialog.querySelector('nav').append(button)
  })
  filter(0)
  document.body.append(dialog)
  dialog.showModal()
}
