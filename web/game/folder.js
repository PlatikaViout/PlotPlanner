// The game folder, as the browser hands it over: a directory handle (File System Access API: Chrome, Edge; it
// can be kept in IndexedDB and reused on the next visit) or the files of an <input webkitdirectory> (every other
// browser, and Chrome and Edge for a folder their own picker refuses; picked again each visit). Either way the files
// stay on the user's computer and are only read.
//
// A "source" is {handle} or {files: Map(relPath -> File)}, with paths relative to the game folder (the one holding
// ffxivgame.ver and sqpack/). Both kinds can be posted to a worker.

/** getFile(relPath) -> Promise<File|null> for a source. */
export function fileGetter(source) {
  if (source.files) return async p => source.files.get(p) ?? null;
  const dirs = new Map([['', source.handle]]), files = new Map();
  async function dir(path) {
    if (!dirs.has(path)) dirs.set(path, (async () => {
      const cut = path.lastIndexOf('/'), parent = await dir(cut < 0 ? '' : path.slice(0, cut));
      return parent && parent.getDirectoryHandle(path.slice(cut + 1)).catch(() => null);
    })());
    return dirs.get(path);
  }
  return p => {
    if (!files.has(p)) files.set(p, (async () => {
      const cut = p.lastIndexOf('/'), d = await dir(cut < 0 ? '' : p.slice(0, cut));
      return d && d.getFileHandle(p.slice(cut + 1)).then(h => h.getFile(), () => null);
    })());
    return files.get(p);
  };
}

const VER = 'ffxivgame.ver';

/** The game folder under a picked directory handle: the folder itself, or its "game" subfolder (people often
 *  pick the install folder one level up). Null if neither has ffxivgame.ver. */
export async function gameDirFromHandle(handle) {
  for (const d of [handle, await handle.getDirectoryHandle('game').catch(() => null)])
    if (d && await d.getFileHandle(VER).then(() => true, () => false)) return d;
  return null;
}

/** A {files} source from an <input webkitdirectory> FileList (or null if it has no ffxivgame.ver). Only the
 *  version file and sqpack/ are kept. */
export function sourceFromFileList(list) {
  const all = [...list].map(f => [f.webkitRelativePath || f.name, f]);
  // The shortest path ending in /ffxivgame.ver marks the game folder.
  const ver = all.map(([p]) => p).filter(p => p === VER || p.endsWith('/' + VER)).sort((a, b) => a.length - b.length)[0];
  if (!ver) return null;
  const root = ver.slice(0, ver.length - VER.length), files = new Map();
  for (const [p, f] of all) {
    if (!p.startsWith(root)) continue;
    const rel = p.slice(root.length);
    if (rel === VER || rel.startsWith('sqpack/')) files.set(rel, f);
  }
  return {files, name: root.replace(/\/$/, '').split('/').pop() || 'game'};
}
