// Histórico volátil de caminhos. Recortar só move os originais ao colar.
export class FileClipboard {
  items = []
  busy = false

  remember(mode, paths, folders = []) {
    const fresh = [...new Set(paths)]
    this.items = [
      ...fresh.map(path => ({path, mode, directory: folders.includes(path)})),
      ...this.items.filter(item => !fresh.includes(item.path))
    ].slice(0, 100)
    this.current = this.items.slice(0, fresh.length)
    if (fresh.length > 100) this.current = fresh.map(path => ({path, mode, directory: folders.includes(path)}))
  }

  get latest() {
    if (!this.current?.length) return null
    return {mode:this.current[0].mode, paths:this.current.map(item => item.path)}
  }

  remove(entries) {
    const paths = new Set(entries.map(entry => entry.path))
    this.items = this.items.filter(item => !paths.has(item.path))
    this.current = this.current?.filter(item => !paths.has(item.path))
  }

  async paste(entries, destination, fs, confirm, notify) {
    if (this.busy || !entries?.length) return
    this.busy = true
    try {
      const remote = destination.startsWith('@remote/') || entries.some(x => x.path.startsWith('@remote/'))
      if (remote && entries.some(x => x.mode === 'cut')) throw Error('Use Copiar para transferências remotas.')
      if (entries.some(x => entries.some(y => x !== y && x.path.startsWith(y.path+'/'))))
        throw Error('Selecione a pasta ou seu conteúdo separadamente.')
      if (remote && !await confirm()) return
      const sub=x=>Number(/\.(srt|vtt|ass|ssa)$/i.test(x.path));
      for (const entry of [...entries].sort((a,b)=>sub(a)-sub(b))) {
        if (entry.mode === 'cut') {
          await fs.move(entry.path, destination)
          this.remove([entry])
          notify()
        } else await fs.copy(entry.path, destination)
      }
      return true
    } finally {
      this.busy = false
    }
  }
}
