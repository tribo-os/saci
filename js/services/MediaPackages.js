// Resolve only children returned by Workspace. Manifest strings never become paths.
const formats = {
  Models3D: ['modelo.json', /\.(glb|gltf|obj|stl|ply|fbx|dae|3ds|3mf|amf|vtk|xyz|pcd|usdz|gcode|wrl|lwo|md2|vox)$/i, 'Modelo 3D'],
  Pictures: ['imagem.json', /\.(jpg|jpeg|png|webp|bmp|tiff?|avif|gif)$/i, 'Imagem'],
  Books: ['livro.json', /\.epub$/i, 'Livro'],
  Videos: ['video.json', /\.(webm|mp4|m4v|ogv|mov|mkv|avi)$/i, 'Vídeo'],
  Music: ['album.json', /\.(mp3|flac|m4a|ogg|wav|opus|aac)$/i, 'Álbum']
};
const title = value => typeof value === 'string' ? value.trim() : '';

async function inspect(fs, folder, library, rows) {
  const [manifest, pattern, label] = formats[library];
  const files = rows.filter(x => x.type === 'file');
  if(['Models3D','Pictures'].includes(library)&&!files.some(x=>x.name===manifest))return;
  const media = files.filter(x => pattern.test(x.name));
  if (!media.length) return;
  const doc = files.find(x => x.name === manifest);
  const meta = doc ? JSON.parse(await fs.read(doc.path)) : {};
  const cover = files.find(x => /\.(png|jpe?g|webp)$/i.test(x.name) &&
    (meta.cover ? x.name === meta.cover : /^(capa|cover|folder)\./i.test(x.name)));
  if (!doc && (!cover || rows.some(x=>x.type==='dir' && x.name!=='legendas'))) return;
  let tracks, main;
  if (library === 'Music') {
    const byName = new Map(media.map(x => [x.name,x]));
    tracks = [];
    for (const track of meta.tracks || []) {
      if (!byName.has(track.file)) continue;
      tracks.push({...byName.get(track.file), displayName:title(track.title) || track.file});
      byName.delete(track.file);
    }
    tracks.push(...[...byName.values()].sort((a,b)=>a.name.localeCompare(b.name,'pt',{numeric:true})));
    tracks = tracks.map((x,i)=>({...x,coverFile:cover,displayName:String(i+1).padStart(2,'0')+' · '+(x.displayName||x.name)}));
    main = tracks[0];
  } else {
    main = meta.file ? media.find(x=>x.name===meta.file) : media.length===1 && media[0];
    if (!main) return;
  }
  const subtitles = rows.find(x=>x.type==='dir' && x.name==='legendas');
  const description = [label,title(meta.artist || meta.author),tracks && tracks.length+(tracks.length===1?' faixa':' faixas')].filter(Boolean).join(' · ');
  const book = library === 'Books' ? { author: title(meta.author), source: title(meta.source) } : undefined;
  return {...folder,displayName:title(meta.title)||folder.name,description,coverFile:cover,
    bundle:{main,tracks,subtitles,book,model:library==='Models3D'}};
}

export function previewItem(item) {
  if (!item.bundle) {
    return item.type === 'file' && /\.epub$/i.test(item.name) ? {...item,book:{}} : item;
  }
  return {...item.bundle.main,displayName:item.displayName,coverFile:item.coverFile,book:item.bundle.book,
    model:item.bundle.model,subtitles:item.bundle.subtitles,packagePath:item.path,tags:item.tags,tagStyles:item.tagStyles};
}

export async function libraryRows(fs,path,rows,raw) {
  if (raw) return rows;
  if (/^Music\/[^/]+$/.test(path)) {
    try { return (await inspect(fs,{path},'Music',rows))?.bundle.tracks || rows; }
    catch { return rows; }
  }
  const library = path === 'Books/Gutenberg' ? 'Books' : path;
  if (!Object.hasOwn(formats,library)) return rows;
  const result = rows.slice();
  const pending = rows.entries();
  async function worker() {
    for (const [index,folder] of pending) {
      if (folder.type !== 'dir') continue;
      try {
        const children = await fs.list(folder.path);
        if (path === 'Books' && folder.path === 'Books/Gutenberg') {
          const items = await libraryRows(fs, folder.path, children, false);
          const books = items.filter(item => item.bundle?.book);
          result[index] = books.length === items.length ? books : [...books, folder];
        } else {
          result[index] = await inspect(fs,folder,library,children) || folder;
        }
      } catch { /* Unreadable or malformed packages remain ordinary folders. */ }
    }
  }
  await Promise.all(Array.from({length:4},worker));
  return result.flat();
}
