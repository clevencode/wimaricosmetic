/**
 * Catálogo canónico — Firebase Firestore (catalog/main).
 * Fallback de leitura: data/products.json só se Firebase não estiver configurado (dev).
 * Escrita: apenas Firestore autenticado (sem dual path localStorage).
 */
window.CatalogStore = (() => {
  const CATEGORY_SKU_PREFIX = {
    skincare: 'SK',
    maquiagem: 'MQ',
    corpo: 'CP',
    cabelos: 'CB',
    kits: 'KT',
  };

  const ACTIVE_OPTIONS = [
    'Vitamina C',
    'Vegano',
    'Cruelty-Free',
    'Sem Parabenos',
    'Ácido Hialurônico',
    'Dermatologicamente Testado',
  ];

  const DEFAULT_STOCK_ALERT = 5;

  const PUBLISH_GAP_LABELS = {
    name: 'Falta nome',
    photo: 'Falta foto',
    description: 'Falta descrição',
  };

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  // —— Status do produto (fonte única para admin e vitrine) ——
  // Publicação: draft === true → Rascunho (fora da vitrine); senão Publicado.
  // Disponibilidade: estoque 0 → Esgotado (automático); available === false → Indisponível (manual).

  function stockOf(product) {
    const n = Number(product?.stock);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  function stockAlertOf(product) {
    const n = Number(product?.stockAlert);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_STOCK_ALERT;
  }

  function hasPhoto(product) {
    return (product?.images || []).some((url) => Boolean(String(url || '').trim()));
  }

  function hasDescription(product) {
    return Boolean(String(product?.shortDescription || '').trim());
  }

  function isDraft(product) {
    return product?.draft === true;
  }

  function isOutOfStock(product) {
    return stockOf(product) <= 0;
  }

  function isLowStock(product) {
    const stock = stockOf(product);
    return stock > 0 && stock <= stockAlertOf(product);
  }

  function isManuallyUnavailable(product) {
    return product?.available === false;
  }

  /** Pode ser pedido na vitrine: disponível e com estoque. */
  function isAvailable(product) {
    return !isManuallyUnavailable(product) && !isOutOfStock(product);
  }

  /** 'available' | 'out_of_stock' | 'unavailable' */
  function availabilityStatus(product) {
    if (isOutOfStock(product)) return 'out_of_stock';
    if (isManuallyUnavailable(product)) return 'unavailable';
    return 'available';
  }

  /** O que falta para publicar: chaves de PUBLISH_GAP_LABELS. */
  function publishGaps(product) {
    const gaps = [];
    if (!String(product?.name || '').trim()) gaps.push('name');
    if (!hasPhoto(product)) gaps.push('photo');
    if (!hasDescription(product)) gaps.push('description');
    return gaps;
  }

  function normalizeProduct(product) {
    const p = product && typeof product === 'object' ? { ...product } : {};
    if (typeof p.available !== 'boolean') p.available = true;
    if (typeof p.draft !== 'boolean') p.draft = false;
    if (typeof p.stock !== 'number' || Number.isNaN(p.stock) || p.stock < 0) {
      p.stock = 0;
    }
    if (typeof p.stockAlert !== 'number' || Number.isNaN(p.stockAlert) || p.stockAlert < 0) {
      p.stockAlert = DEFAULT_STOCK_ALERT;
    }
    if (p.costPrice === undefined) p.costPrice = null;
    else if (p.costPrice !== null) {
      const cost = Number(p.costPrice);
      p.costPrice = Number.isNaN(cost) || cost < 0 ? null : cost;
    }
    if (!Array.isArray(p.images)) p.images = [];
    if (!Array.isArray(p.specs)) p.specs = [];
    if (!Array.isArray(p.actives)) p.actives = [];
    if (typeof p.usage !== 'string') p.usage = '';
    if (typeof p.composition !== 'string') p.composition = '';
    if (p.badge === undefined) p.badge = null;
    if (p.price === undefined) p.price = null;
    if (!p.category || typeof p.category !== 'object') {
      p.category = { slug: '', label: '' };
    }
    return p;
  }

  function normalizeCatalog(data) {
    const raw = data && typeof data === 'object' ? data : {};
    return {
      categories: Array.isArray(raw.categories) ? clone(raw.categories) : [],
      products: Array.isArray(raw.products)
        ? raw.products.map((p) => normalizeProduct(p))
        : [],
    };
  }

  // Revisão do documento no Firestore lida/gravada por este aparelho (controlo de conflito).
  let revision = 0;
  let saveChain = Promise.resolve();
  // Limite do Firestore: 1 MiB por documento; avisa antes de chegar lá.
  const MAX_CATALOG_BYTES = 900 * 1024;

  /**
   * Separa o que é público (vai para catalog/main, lido pela vitrine) do que é
   * só da loja (preço de custo → catalog_private/main).
   */
  function splitPrivate(catalog) {
    const costs = {};
    const products = (catalog.products || []).map((product) => {
      const { costPrice, ...rest } = product;
      const cost = Number(costPrice);
      if (costPrice !== null && costPrice !== undefined && Number.isFinite(cost) && cost >= 0) {
        costs[product.id] = cost;
      }
      return rest;
    });
    return { publicCatalog: { ...catalog, products }, costs };
  }

  function mergePrivate(catalog, costs) {
    catalog.products.forEach((product) => {
      if (Object.prototype.hasOwnProperty.call(costs, product.id)) {
        product.costPrice = costs[product.id];
      }
    });
    return catalog;
  }

  function firebaseReady() {
    return Boolean(window.WimariFirebase?.isConfigured?.());
  }

  async function fetchSeed(path) {
    const res = await fetch(path, { cache: 'no-store' });
    if (!res.ok) throw new Error('Não foi possível carregar o catálogo seed.');
    return normalizeCatalog(await res.json());
  }

  async function loadFromFirebase() {
    const raw = await window.WimariFirebase.loadCatalog();
    if (!raw) return null;
    revision = raw.rev || 0;
    return normalizeCatalog(raw);
  }

  async function saveCatalog(catalog) {
    if (!firebaseReady()) {
      throw new Error('Firebase não configurado — não é possível salvar.');
    }
    const normalized = normalizeCatalog(catalog);
    const { publicCatalog, costs } = splitPrivate(normalized);
    const bytes = new Blob([JSON.stringify(publicCatalog)]).size;
    if (bytes > MAX_CATALOG_BYTES) {
      throw new Error('Catálogo grande demais para salvar (limite do Firebase). Remova produtos ou textos longos.');
    }
    // Uma gravação de cada vez: a seguinte usa a revisão que a anterior deixou.
    const run = saveChain.then(async () => {
      revision = await window.WimariFirebase.saveCatalog(publicCatalog, costs, revision);
    });
    saveChain = run.catch(() => {});
    await run;
    return normalized;
  }

  async function loadForVitrine(seedPath) {
    if (firebaseReady()) {
      try {
        const cloud = await loadFromFirebase();
        if (cloud) {
          return { catalog: cloud, source: 'firebase', preview: false };
        }
      } catch (err) {
        console.warn('[CatalogStore] Firebase leitura falhou, usando seed', err);
      }
    }
    const seed = await fetchSeed(seedPath);
    return { catalog: seed, source: 'seed', preview: false };
  }

  async function loadForAdmin(seedPath) {
    const seed = await fetchSeed(seedPath);
    if (!firebaseReady()) {
      return { catalog: clone(seed), source: 'seed', seed, firebase: false };
    }
    try {
      let cloud = await loadFromFirebase();
      if (!cloud) {
        const result = await window.WimariFirebase.seedCatalogIfEmpty(splitPrivate(seed).publicCatalog);
        revision = Number(result.catalog?.rev) || 0;
        cloud = normalizeCatalog(result.catalog);
        return {
          catalog: cloud,
          source: 'firebase',
          seed,
          firebase: true,
          seeded: result.seeded,
        };
      }
      // O documento privado prevalece; custos antigos que só existem no público ficam até a migração.
      const legacyCosts = cloud.products.some((p) => p.costPrice !== null);
      let costs;
      try {
        costs = await window.WimariFirebase.loadPrivate();
      } catch (err) {
        if (err?.code === 'permission-denied') {
          throw new Error(
            'Sem acesso aos dados privados da loja: confira as regras do Firestore e o documento admins/{uid} (firebase/SETUP.md).'
          );
        }
        throw err;
      }
      mergePrivate(cloud, costs);
      if (legacyCosts) {
        // Migração única: tira o preço de custo do documento público (catalog/main).
        await saveCatalog(cloud);
      }
      return { catalog: cloud, source: 'firebase', seed, firebase: true, seeded: false };
    } catch (err) {
      if (err?.code === 'auth/required' || /login/i.test(err?.message || '')) {
        throw err;
      }
      console.warn('[CatalogStore] Admin Firebase falhou', err);
      throw new Error(err?.message || 'Falha ao carregar catálogo no Firebase.');
    }
  }

  function slugify(text) {
    return String(text || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
  }

  function uniqueId(base, products) {
    const root = slugify(base) || `produto-${Date.now()}`;
    const ids = new Set((products || []).map((p) => p.id));
    if (!ids.has(root)) return root;
    let i = 2;
    while (ids.has(`${root}-${i}`)) i += 1;
    return `${root}-${i}`;
  }

  function categorySkuPrefix(slug) {
    return CATEGORY_SKU_PREFIX[slug] || 'GN';
  }

  function suggestSku(categorySlug, products) {
    const prefix = categorySkuPrefix(categorySlug);
    const re = new RegExp(`^WM-${prefix}-(\\d+)$`, 'i');
    let max = 0;
    (products || []).forEach((p) => {
      const m = String(p.ref || '').match(re);
      if (m) max = Math.max(max, Number(m[1]));
    });
    const next = String(max + 1).padStart(3, '0');
    return `WM-${prefix}-${next}`;
  }

  function createEmptyProduct(categories, products) {
    const first = categories?.[0] || { slug: 'skincare', label: 'Skincare' };
    return normalizeProduct({
      id: uniqueId('novo-produto', products),
      ref: suggestSku(first.slug, products),
      name: '',
      category: { slug: first.slug, label: first.label },
      price: null,
      costPrice: null,
      badge: null,
      available: true,
      draft: true,
      stock: 0,
      stockAlert: DEFAULT_STOCK_ALERT,
      shortDescription: '',
      usage: '',
      composition: '',
      actives: [],
      specs: [{ label: 'Volume', value: '' }],
      images: [],
    });
  }

  async function uploadImage(blobOrDataUrl, meta) {
    if (!firebaseReady()) throw new Error('Firebase não configurado.');
    return window.WimariFirebase.uploadProductImage(blobOrDataUrl, meta);
  }

  /**
   * Apaga do Storage as fotos que nenhum produto do catálogo usa mais.
   * Melhor esforço: falhas ficam só no console (a foto órfã não quebra nada).
   */
  async function deleteUnusedImages(urls, products) {
    if (!firebaseReady()) return;
    const inUse = new Set();
    (products || []).forEach((p) => (p.images || []).forEach((u) => inUse.add(u)));
    const targets = [...new Set(urls || [])].filter((u) => u && !inUse.has(u));
    await Promise.all(
      targets.map((url) =>
        window.WimariFirebase.deleteProductImage(url).catch((err) => {
          console.warn('[CatalogStore] Não foi possível apagar a foto', url, err);
        })
      )
    );
  }

  return {
    ACTIVE_OPTIONS,
    CATEGORY_SKU_PREFIX,
    DEFAULT_STOCK_ALERT,
    PUBLISH_GAP_LABELS,
    clone,
    stockOf,
    stockAlertOf,
    hasPhoto,
    hasDescription,
    isDraft,
    isOutOfStock,
    isLowStock,
    isManuallyUnavailable,
    isAvailable,
    availabilityStatus,
    publishGaps,
    normalizeProduct,
    normalizeCatalog,
    firebaseReady,
    fetchSeed,
    loadForVitrine,
    loadForAdmin,
    saveCatalog,
    uploadImage,
    deleteUnusedImages,
    slugify,
    uniqueId,
    categorySkuPrefix,
    suggestSku,
    createEmptyProduct,
  };
})();
