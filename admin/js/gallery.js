/**
 * Galeria com pastas para escolher fotos no computador — portada do PhotoGrid
 * (src/gallery.ts, parte "browser"). No celular o admin usa o seletor padrão do
 * aparelho, que já mostra os álbuns; um site não consegue ler as pastas do celular.
 *
 * Fontes:
 * - pasta do computador ligada pela utilizadora (File System Access, Chrome/Edge),
 *   memorizada em IndexedDB para a próxima vez;
 * - sem essa API (Firefox/Safari), pasta escolhida com <input webkitdirectory>,
 *   lembrada só enquanto a página estiver aberta.
 * Todas expõem a mesma interface: albums(), items(), thumb(), file(), dispose().
 */
window.WimariGallery = (() => {
  const ALL_ID = '__all__';
  const ALL_NAME = 'Recentes';
  const IMAGE_EXT = /\.(jpe?g|png|webp|gif|avif|heic|heif|bmp)$/i;

  /** Limites da leitura de uma pasta (evita congelar com o disco inteiro). */
  const MAX_FILES = 5000;
  const MAX_DEPTH = 4;

  /* Fila de trabalho: miniaturas são caras (descodificar fotos grandes), por
   * isso poucas de cada vez e só as que estão no ecrã. */
  function limiter(concurrency) {
    let active = 0;
    const queue = [];
    const next = () => {
      if (active >= concurrency) return;
      const run = queue.shift();
      if (run) run();
    };
    return (task) =>
      new Promise((resolve, reject) => {
        queue.push(() => {
          active += 1;
          task()
            .then(resolve, reject)
            .finally(() => {
              active -= 1;
              next();
            });
        });
        next();
      });
  }

  /** Agrupa ficheiros por pasta (« Recentes » primeiro, depois pastas por ordem alfabética). */
  function groupAlbums(entries) {
    const sorted = entries.slice().sort((a, b) => b.modified - a.modified);
    const byAlbum = new Map([[ALL_ID, sorted.map((e) => e.id)]]);
    for (const e of sorted) {
      const list = byAlbum.get(e.folder);
      if (list) list.push(e.id);
      else byAlbum.set(e.folder, [e.id]);
    }
    const folders = [...byAlbum.keys()].filter((k) => k !== ALL_ID).sort((a, b) => a.localeCompare(b));
    const album = (id, name) => {
      const ids = byAlbum.get(id);
      return { id, name, count: ids.length, coverId: ids[0] ?? null };
    };
    return {
      albums: [album(ALL_ID, ALL_NAME), ...folders.map((f) => album(f, f.split('/').pop() || f))],
      byAlbum,
    };
  }

  /** Miniatura: reduz a foto e guarda como URL de blob. */
  async function makeThumb(file, size) {
    const probe = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = size / Math.min(probe.width, probe.height);
    const w = Math.max(1, Math.round(probe.width * Math.min(1, k)));
    const h = Math.max(1, Math.round(probe.height * Math.min(1, k)));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(probe, 0, 0, w, h);
    probe.close();
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.8));
    if (!blob) throw new Error('miniatura');
    return URL.createObjectURL(blob);
  }

  function sourceFromEntries(label, entries) {
    const byId = new Map(entries.map((e) => [e.id, e]));
    const { albums, byAlbum } = groupAlbums(entries);
    const urls = new Map();
    const run = limiter(3);
    return {
      label,
      albums: async () => albums,
      items: async (albumId) => byAlbum.get(albumId) ?? [],
      thumb(id, size) {
        let p = urls.get(id);
        if (!p) {
          const e = byId.get(id);
          p = e ? run(async () => makeThumb(await e.get(), size)) : Promise.reject(new Error('foto'));
          p.catch(() => urls.delete(id)); // permite tentar de novo
          urls.set(id, p);
        }
        return p;
      },
      async file(id) {
        const e = byId.get(id);
        if (!e) throw new Error('Foto já não existe.');
        return e.get();
      },
      dispose() {
        for (const p of urls.values()) p.then(URL.revokeObjectURL, () => undefined);
        urls.clear();
      },
    };
  }

  const canLinkFolder = typeof window !== 'undefined' && 'showDirectoryPicker' in window;

  async function scanDirectory(root) {
    const out = [];
    async function walk(dir, path, depth) {
      for await (const h of dir.values()) {
        if (out.length >= MAX_FILES) return;
        if (h.name.startsWith('.')) continue;
        if (h.kind === 'directory') {
          if (depth < MAX_DEPTH) await walk(h, path ? `${path}/${h.name}` : h.name, depth + 1);
        } else if (IMAGE_EXT.test(h.name)) {
          const file = await h.getFile();
          const fh = h;
          out.push({
            id: `${path}/${h.name}`,
            folder: path || root.name,
            modified: file.lastModified,
            get: () => fh.getFile(),
          });
        }
      }
    }
    await walk(root, '', 0);
    return out;
  }

  /* Pasta ligada guardada em IndexedDB (o handle sobrevive a recarregar a página). */
  const DB = 'wimari-admin';
  const STORE = 'kv';
  const KEY = 'photo-folder';

  function idb(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const req = fn(open.result.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      };
    });
  }

  async function savedFolder() {
    try {
      return (await idb('readonly', (s) => s.get(KEY))) ?? null;
    } catch {
      return null;
    }
  }

  async function forgetFolder() {
    sessionFolder = null;
    await idb('readwrite', (s) => s.delete(KEY)).catch(() => undefined);
  }

  /**
   * Pasta já ligada, se o browser ainda der permissão. `ask`: pode pedir
   * permissão (só dentro de um clique da utilizadora).
   * Devolve a fonte, null (nenhuma pasta) ou 'needs-permission'.
   */
  async function reopenLinkedFolder(ask) {
    const dir = await savedFolder();
    if (!dir?.queryPermission) return null;
    let state = await dir.queryPermission({ mode: 'read' });
    if (state === 'prompt') {
      if (!ask || !dir.requestPermission) return 'needs-permission';
      state = await dir.requestPermission({ mode: 'read' });
    }
    if (state !== 'granted') return null;
    return sourceFromEntries(dir.name, await scanDirectory(dir));
  }

  /** Nome da pasta ligada (para o botão de permissão), sem pedir nada. */
  async function linkedFolderName() {
    return (await savedFolder())?.name ?? null;
  }

  /** Escolher e ligar uma pasta (Chrome/Edge no computador). null se cancelado. */
  async function linkFolder() {
    let dir;
    try {
      dir = await window.showDirectoryPicker({ id: 'wimari-fotos', mode: 'read', startIn: 'pictures' });
    } catch {
      return null; // cancelado
    }
    await idb('readwrite', (s) => s.put(dir, KEY)).catch(() => undefined);
    return sourceFromEntries(dir.name, await scanDirectory(dir));
  }

  /**
   * Pasta escolhida com <input webkitdirectory> fica lembrada enquanto a
   * página estiver aberta (o browser não deixa guardá-la para depois).
   */
  let sessionFolder = null;
  const rememberedFolder = () => sessionFolder;

  function folderFromFiles(files) {
    const images = Array.from(files).filter((f) => IMAGE_EXT.test(f.name));
    if (!images.length) return null;
    const entries = images.map((f) => {
      const rel = f.webkitRelativePath || f.name;
      const parts = rel.split('/');
      parts.pop();
      return { id: rel, folder: parts.join('/') || 'Pasta', modified: f.lastModified, get: async () => f };
    });
    const root = entries[0].folder.split('/')[0] || 'Pasta';
    sessionFolder = sourceFromEntries(root, entries);
    return sessionFolder;
  }

  /**
   * Computador = rato/trackpad como ponteiro principal. No celular/tablet fica
   * o seletor padrão do aparelho.
   */
  function isDesktop() {
    return window.matchMedia?.('(pointer: fine) and (hover: hover)').matches ?? false;
  }

  return {
    ALL_ID,
    canLinkFolder,
    isDesktop,
    groupAlbums,
    linkFolder,
    reopenLinkedFolder,
    linkedFolderName,
    forgetFolder,
    folderFromFiles,
    rememberedFolder,
  };
})();
