// ======== Sélecteurs et état ========
const els = {
  folderName: document.getElementById('folderName'),
  permBadge: document.getElementById('permBadge'),
  fileList: document.getElementById('fileList'),
  openFolder: document.getElementById('openFolder'),
  dirInput: document.getElementById('dirInput'),
  newFile: document.getElementById('newFile'),
  run: document.getElementById('run'),
  reset: document.getElementById('reset'),
  status: document.getElementById('status'),
  preview: document.getElementById('preview'),
  back: document.getElementById('back'),
  frame: document.getElementById('frame'),
  editorHost: document.getElementById('ed'),
  renameFile: document.getElementById('renameFile'),
  deleteFile: document.getElementById('deleteFile'),
  // NOUVEAU
  openExternal: document.getElementById('openExternal'),
  downloadHtml: document.getElementById('downloadHtml'),
};

const STORAGE_KEY = 'mini-ide-folder-v1';

// Fichiers gérés: Map<path, {name, ext, content, handle?, dirty}>
const files = new Map();
let currentPath = null;
let dirHandle = null; // FileSystemDirectoryHandle si dispo
let view = null;

const ALLOWED = ['.html', '.css', '.js', '.py'];

// ======== Utilitaires ========
const sleep = (ms)=> new Promise(r=>setTimeout(r,ms));
function setStatus(text){
  els.status.textContent = text;
  clearTimeout(setStatus._t);
  setStatus._t = setTimeout(()=> els.status.textContent='Prêt', 1600);
}
function extOf(name){
  const m = name.toLowerCase().match(/\.(html|css|js|py)$/);
  return m ? '.'+m[1] : '';
}
function modeFor(ext){
  if (ext === '.html') return 'htmlmixed';
  if (ext === '.css')  return 'css';
  if (ext === '.js')   return 'javascript';
  if (ext === '.py')   return 'python';
  return 'text/plain';
}
function isFSAPISupported(){ return 'showDirectoryPicker' in window && 'FileSystemHandle' in window; }
function fileExists(name){ return files.has(name); }

function saveSession(){
  const data = {
    folderName: els.folderName.textContent || 'Aucun dossier',
    active: currentPath,
    files: Array.from(files.values()).map(f=>({name:f.name, path:f.path, ext:f.ext, content:f.content}))
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}
function loadSession(){
  try{
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY)||'null');
    if(!data) return;
    files.clear();
    for(const f of data.files||[]){
      files.set(f.path || f.name, {...f, dirty:false});
    }
    renderFileList();
    if (files.size){
      const toOpen = data.active && files.has(data.active) ? data.active : Array.from(files.keys())[0];
      openFile(toOpen);
    }
    els.folderName.textContent = data.folderName || 'Session locale';
    els.permBadge.hidden = false;
    els.permBadge.textContent = 'Lecture seule';
    setStatus('Session locale restaurée');
  }catch{}
}
function renderFileList(){
  els.fileList.innerHTML = '';
  const items = Array.from(files.values()).sort((a,b)=> a.name.localeCompare(b.name));
  for(const f of items){
    const li = document.createElement('li');
    li.dataset.path = f.path;
    li.className = (f.path === currentPath) ? 'active' : '';
    li.title = 'Clic: ouvrir • F2: renommer • Suppr: supprimer';
    li.innerHTML = `<span class="name">${f.name}</span><span class="ext">${f.ext}</span>`;
    li.addEventListener('click', ()=> openFile(f.path));
    li.addEventListener('dblclick', ()=> renameFile()); // double-clic = renommer
    els.fileList.appendChild(li);
  }
  const hasSelection = !!currentPath;
  els.renameFile.disabled = !hasSelection;
  els.deleteFile.disabled = !hasSelection;
}

// ======== Éditeur ========
function ensureEditor(){
  if (view) return view;
  view = CodeMirror(els.editorHost, {
    value: '',
    mode: 'htmlmixed',
    theme: 'dracula',
    lineNumbers: true,
    lineWrapping: true,
    indentUnit: 2, tabSize: 2, indentWithTabs: false,
    styleActiveLine: true,
  });
  view.on('change', onEditorChange);
  return view;
}
function onEditorChange(){
  if(!currentPath) return;
  const f = files.get(currentPath); if(!f) return;
  f.content = view.getValue();
  f.dirty = true;
  saveSession();
  if (f.handle && f.writable !== false){ scheduleWriteFile(f); }
}

let writeTimer = null;
function scheduleWriteFile(fileObj){
  clearTimeout(writeTimer);
  writeTimer = setTimeout(()=> writeFileNow(fileObj).catch(console.error), 400);
}
async function writeFileNow(fileObj){
  try{
    if(!fileObj.handle) return;
    const perm = await fileObj.handle.queryPermission({mode:'readwrite'});
    if (perm !== 'granted'){
      const req = await fileObj.handle.requestPermission({mode:'readwrite'});
      if (req !== 'granted'){ els.permBadge.hidden = false; els.permBadge.textContent = 'Lecture seule'; return; }
    }
    const writable = await fileObj.handle.createWritable();
    await writable.write(fileObj.content);
    await writable.close();
    fileObj.dirty = false;
    els.permBadge.hidden = true;
    setStatus(`Enregistré: ${fileObj.name}`);
  }catch(e){
    console.error(e);
    els.permBadge.hidden = false; els.permBadge.textContent = 'Lecture seule';
  }
}

function openFile(path){
  const f = files.get(path); if(!f) return;
  ensureEditor();
  currentPath = path;
  view.setOption('mode', modeFor(f.ext));
  view.setValue(f.content || '');
  renderFileList();
  setStatus(`Ouvert: ${f.name}`);
  setTimeout(()=> view.refresh(), 0);
}

// ======== Ouverture dossier ========
async function openDirectoryFS(){
  try{
    dirHandle = await window.showDirectoryPicker({id:'mini-ide', mode:'readwrite'});
    els.folderName.textContent = dirHandle.name || 'Dossier';
    els.permBadge.hidden = true;

    files.clear();
    for await (const [name, handle] of dirHandle.entries()){
      if (handle.kind !== 'file') continue;
      const ext = extOf(name);
      if (!ALLOWED.includes(ext)) continue;
      const file = await handle.getFile();
      const text = await file.text();
      const path = name;
      files.set(path, { path, name, ext, content: text, handle, dirty:false });
    }
    // Dossier vide: créer index.html + script.py
    if (!files.size){
      const starter = [
        { name: 'index.html', ext: '.html', content: demoHTML() },
        { name: 'script.py',  ext: '.py',   content: demoPy() },
      ];
      for (const s of starter){
        const h = await createFileHandle(s.name);
        files.set(s.name, { path:s.name, name:s.name, ext:s.ext, content:s.content, handle:h, dirty:true });
        if (h) await writeFileNow(files.get(s.name));
      }
    }
    renderFileList();
    openFile(Array.from(files.keys())[0]);
    saveSession();
    setStatus('Dossier ouvert');
  }catch(e){
    if (e && e.name === 'AbortError') return;
    console.error(e);
    setStatus('Ouverture annulée ou non autorisée');
  }
}
async function createFileHandle(name){
  if(!dirHandle) return null;
  try{ return await dirHandle.getFileHandle(name, {create:true}); }
  catch(e){ console.error(e); return null; }
}
async function openDirectoryFallback(fileList){
  els.folderName.textContent = fileList.length ? (fileList[0].webkitRelativePath.split('/')[0] || 'Dossier') : 'Dossier';
  els.permBadge.hidden = false; els.permBadge.textContent = 'Lecture seule';
  files.clear();
  for(const f of fileList){
    const name = f.name;
    const ext = extOf(name);
    if (!ALLOWED.includes(ext)) continue;
    const text = await f.text();
    files.set(name, { path:name, name, ext, content:text, handle:null, dirty:false });
  }
  if (!files.size){
    files.set('index.html', { path:'index.html', name:'index.html', ext:'.html', content: demoHTML(), handle:null, dirty:false });
    files.set('script.py',  { path:'script.py',  name:'script.py',  ext:'.py',   content: demoPy(),   handle:null, dirty:false });
  }
  renderFileList();
  openFile(Array.from(files.keys())[0]);
  saveSession();
  setStatus('Dossier chargé (fallback)');
}

// ======== Nouveau fichier ========
async function createNewFile(){
  let name = prompt('Nom du fichier (ex: page.html, styles.css, app.js, script.py)');
  if (!name) return;
  name = name.trim();
  const ext = extOf(name);
  if (!ALLOWED.includes(ext)){ alert('Le fichier doit se terminer par .html, .css, .js ou .py'); return; }
  if (fileExists(name)){ alert('Un fichier avec ce nom existe déjà.'); return; }

  const content =
    ext === '.html' ? demoHTML() :
    ext === '.css'  ? '/* Nouveau fichier CSS */\n' :
    ext === '.js'   ? '// Nouveau fichier JS\n' :
                      '# Nouveau fichier Python\nprint("Hello, world!")\n';

  let handle = null;
  if (dirHandle && isFSAPISupported()){
    handle = await createFileHandle(name);
    if (handle){
      try{ const w = await handle.createWritable(); await w.write(content); await w.close(); }
      catch(e){ console.error(e); }
    }
  }
  files.set(name, { path:name, name, ext, content, handle, dirty:false });
  renderFileList();
  openFile(name);
  saveSession();
}

// ======== Renommer ========
async function renameFile(){
  if (!currentPath) return;
  const old = files.get(currentPath); if (!old) return;
  const proposed = prompt('Nouveau nom (ex: index.html, styles.css, app.js, script.py)', old.name);
  if (!proposed || proposed === old.name) return;

  const newName = proposed.trim();
  const newExt = extOf(newName);
  if (!ALLOWED.includes(newExt)){ alert('Le fichier doit se terminer par .html, .css, .js ou .py'); return; }
  if (fileExists(newName)){ alert('Un fichier avec ce nom existe déjà.'); return; }

  if (!dirHandle || !isFSAPISupported()){
    files.delete(old.path);
    const renamed = { ...old, name:newName, ext:newExt, path:newName };
    files.set(newName, renamed);
    currentPath = newName;
    renderFileList(); openFile(currentPath); saveSession();
    setStatus(`Renommé: ${old.name} → ${newName}`);
    return;
  }

  try{
    const newHandle = await dirHandle.getFileHandle(newName, {create:true});
    const writable = await newHandle.createWritable();
    await writable.write(old.content || '');
    await writable.close();
    try{ await dirHandle.removeEntry(old.name, {recursive:false}); }catch(e){ console.warn('removeEntry:', e); }

    files.delete(old.path);
    const renamed = { ...old, name:newName, ext:newExt, path:newName, handle:newHandle, dirty:false };
    files.set(newName, renamed);
    currentPath = newName;
    renderFileList(); openFile(currentPath); saveSession();
    setStatus(`Renommé: ${old.name} → ${newName}`);
  }catch(e){
    console.error(e);
    alert('Échec du renommage (permissions ?).');
  }
}

// ======== Supprimer ========
async function deleteFile(){
  if (!currentPath) return;
  const f = files.get(currentPath); if(!f) return;
  if (!confirm(`Supprimer définitivement “${f.name}” ?`)) return;

  if (dirHandle && isFSAPISupported()){
    try{ await dirHandle.removeEntry(f.name, {recursive:false}); }
    catch(e){ console.error(e); alert('Impossible de supprimer sur le disque (permissions ?)'); return; }
  }

  files.delete(f.path);
  const next = Array.from(files.keys())[0] || null;
  currentPath = next;
  renderFileList();
  if (next) openFile(next);
  else { ensureEditor(); view.setValue(''); }
  saveSession();
  setStatus(`Supprimé: ${f.name}`);
}

// ======== Aperçu (iframe / nouvel onglet / téléchargement) ========
function buildDoc(entryHtmlPath){
  const htmlFile = files.get(entryHtmlPath);
  const html = htmlFile ? htmlFile.content : '<!doctype html><html><body><h1>Sans HTML</h1></body></html>';

  const cssTags = Array.from(files.values()).filter(f=>f.ext==='.css')
    .map(f=>`<style>\n${f.content}\n</style>`).join('\n');

  const jsTags = Array.from(files.values()).filter(f=>f.ext==='.js')
    .map(f=>`<script>\n${f.content}\n<\/script>`).join('\n');

  let out = html;
  if (/<\/head>/i.test(out)) out = out.replace(/<\/head>/i, `${cssTags}\n</head>`);
  else out = `<!doctype html><html><head>${cssTags}</head>` + out.replace(/<!doctype html>/i,'').replace(/<html[^>]*>/i,'').replace(/<\/html>/i,'');
  if (/<\/body>/i.test(out)) out = out.replace(/<\/body>/i, `${jsTags}\n</body>`);
  else out = out.replace(/<\/html>/i,'') + `\n${jsTags}\n</html>`;
  return out;
}
function getEntryHtmlPath(){
  return (currentPath && files.get(currentPath)?.ext === '.html')
    ? currentPath
    : Array.from(files.values()).find(f=>f.ext==='.html')?.path || null;
}
function runPreview(){
  const entry = getEntryHtmlPath();
  if (!entry){ alert('Ajoutez au moins un fichier .html pour exécuter.'); return; }
  els.frame.srcdoc = buildDoc(entry);
  els.preview.classList.remove('hidden');
  els.preview.setAttribute('aria-hidden','false');
  setStatus('Aperçu généré');
}
function backToCode(){
  els.preview.classList.add('hidden');
  els.preview.setAttribute('aria-hidden','true');
  els.frame.srcdoc = '<!doctype html><html><body></body></html>';
  setStatus('Retour au code');
}
// NOUVEAU: ouvrir dans un nouvel onglet (comme VS Code “Open in Browser”)
function openInNewTab(){
  const entry = getEntryHtmlPath();
  if (!entry){ alert('Ajoutez au moins un fichier .html pour exécuter.'); return; }
  const html = buildDoc(entry);
  const blob = new Blob([html], {type:'text/html'});
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank', 'noopener,noreferrer'); // s’ouvre dans le navigateur courant (Chrome si vous l’utilisez)
  // Libère l’URL après 1 minute
  setTimeout(()=> URL.revokeObjectURL(url), 60_000);
  setStatus('Ouvert dans un nouvel onglet');
}
// NOUVEAU: télécharger le HTML assemblé
function downloadBundledHtml(){
  const entry = getEntryHtmlPath();
  if (!entry){ alert('Ajoutez au moins un fichier .html pour télécharger.'); return; }
  const html = buildDoc(entry);
  const blob = new Blob([html], {type:'text/html'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'aperçu.html';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(()=> URL.revokeObjectURL(a.href), 0);
  setStatus('HTML téléchargé');
}

// ======== Démo HTML par défaut ========
function demoHTML(){
  return `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Démo</title>
</head>
<body>
  <h1>Bonjour 👋</h1>
  <p>Créez des fichiers .html, .css, .js, .py dans la colonne de gauche, puis Exécuter.</p>
  <button id="btn">Clique-moi</button>
  <p id="msg"></p>
</body>
</html>`;
}
// ======== Démo Python par défaut ========
function demoPy(){
  return `# Démo Python (éditable dans l'IDE)
# Ceci n'est pas exécuté dans l'aperçu web.
# Utilisez Pyodide/PyScript si vous voulez exécuter du Python dans le navigateur.
def hello(name="Monde"):
    return f"Bonjour, {name}!"

if __name__ == "__main__":
    print(hello())
`;
}

// ======== Événements UI ========
els.openFolder.addEventListener('click', async ()=>{
  if (isFSAPISupported()){ await openDirectoryFS(); } else { els.dirInput.click(); }
});
els.dirInput.addEventListener('change', async (e)=>{
  const list = Array.from(e.target.files || []); if (!list.length) return;
  await openDirectoryFallback(list); els.dirInput.value = '';
});
els.newFile.addEventListener('click', createNewFile);
els.renameFile.addEventListener('click', renameFile);
els.deleteFile.addEventListener('click', deleteFile);

els.run.addEventListener('click', runPreview);
els.back.addEventListener('click', backToCode);
// NOUVEAU
els.openExternal?.addEventListener('click', openInNewTab);
els.downloadHtml?.addEventListener('click', downloadBundledHtml);

els.reset.addEventListener('click', ()=>{
  if (!confirm('Remettre un exemple et vider la session locale ?')) return;
  files.clear();
  const base = [
    {name:'index.html', ext:'.html', content: demoHTML()},
    {name:'styles.css', ext:'.css',  content: 'body{font-family:system-ui;margin:2rem} h1{color:#2563eb}'},
    {name:'app.js',     ext:'.js',   content: "document.getElementById('btn')?.addEventListener('click',()=>{document.getElementById('msg').textContent='Hello '+new Date().toLocaleTimeString('fr-FR')})"},
    {name:'script.py',  ext:'.py',   content: demoPy()},
  ];
  for (const b of base){ files.set(b.name, {...b, path:b.name, handle:null, dirty:false}); }
  renderFileList();
  openFile('index.html');
  saveSession();
  setStatus('Réinitialisé');
});

// Raccourcis clavier
window.addEventListener('keydown', (e)=>{
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter'){ e.preventDefault(); runPreview(); }
  if (e.key === 'Escape' && !els.preview.classList.contains('hidden')){ backToCode(); }
  if (e.key === 'F2'){ e.preventDefault(); renameFile(); }
  if (e.key === 'Delete'){ e.preventDefault(); deleteFile(); }
});

// ======== Init ========
(function init(){
  ensureEditor();
  if (!localStorage.getItem(STORAGE_KEY)){
    const base = [
      {name:'index.html', ext:'.html', content: demoHTML()},
      {name:'styles.css', ext:'.css',  content: 'body{font-family:system-ui;margin:2rem} h1{color:#2563eb}'},
      {name:'app.js',     ext:'.js',   content: "document.getElementById('btn')?.addEventListener('click',()=>{document.getElementById('msg').textContent='Hello '+new Date().toLocaleTimeString('fr-FR')})"},
      {name:'script.py',  ext:'.py',   content: demoPy()},
    ];
    for (const b of base){ files.set(b.name, {...b, path:b.name, handle:null, dirty:false}); }
    renderFileList();
    openFile('index.html');
  }else{
    loadSession();
  }
})();
