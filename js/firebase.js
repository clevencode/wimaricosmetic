/**
 * Init Firebase Wimari (Auth + Firestore + Storage).
 * Config: js/firebase-config.js (gerado por scripts/setup-firebase.mjs)
 * Setup: firebase/SETUP.md
 */
window.WimariFirebase = (() => {
  const CATALOG_DOC_PATH = { collection: 'catalog', id: 'main' };
  // Dados só da loja (preço de custo): leitura/escrita apenas com login — ver firestore.rules.
  const PRIVATE_DOC_PATH = { collection: 'catalog_private', id: 'main' };
  const STORAGE_PREFIX = 'product-images';

  let app = null;
  let auth = null;
  let db = null;
  let storage = null;

  function cleanEnv(value) {
    return String(value ?? '')
      .trim()
      .replace(/^["']|["']$/g, '');
  }

  function readOptions() {
    const merged = window.WIMARI_FIREBASE_CONFIG || {};
    const apiKey = cleanEnv(merged.apiKey);
    const authDomain = cleanEnv(merged.authDomain);
    const projectId = cleanEnv(merged.projectId);
    const appId = cleanEnv(merged.appId);
    if (!apiKey || !authDomain || !projectId || !appId) return null;
    const storageBucket =
      cleanEnv(merged.storageBucket) || `${projectId}.appspot.com`;
    const messagingSenderId = cleanEnv(merged.messagingSenderId) || undefined;
    return { apiKey, authDomain, projectId, storageBucket, appId, messagingSenderId };
  }

  function isConfigured() {
    return readOptions() != null && typeof window.firebase !== 'undefined';
  }

  function ensureApp() {
    if (app) return app;
    if (typeof window.firebase === 'undefined') {
      throw new Error('Firebase SDK não carregou.');
    }
    const options = readOptions();
    if (!options) {
      throw new Error('Firebase não configurado — veja firebase/SETUP.md');
    }
    if (!firebase.apps.length) {
      app = firebase.initializeApp(options);
    } else {
      app = firebase.app();
    }
    return app;
  }

  function getAuth() {
    if (auth) return auth;
    ensureApp();
    auth = firebase.auth();
    return auth;
  }

  function getDb() {
    if (db) return db;
    ensureApp();
    db = firebase.firestore();
    return db;
  }

  function getStorage() {
    if (storage) return storage;
    ensureApp();
    storage = firebase.storage();
    return storage;
  }

  function catalogRef() {
    return getDb().collection(CATALOG_DOC_PATH.collection).doc(CATALOG_DOC_PATH.id);
  }

  function privateRef() {
    return getDb().collection(PRIVATE_DOC_PATH.collection).doc(PRIVATE_DOC_PATH.id);
  }

  /** Custos por id de produto: { [productId]: number }. */
  async function loadPrivate() {
    requireUser();
    const snap = await privateRef().get();
    const costs = snap.exists ? snap.data()?.costs : null;
    return costs && typeof costs === 'object' ? costs : {};
  }

  function onAuth(callback) {
    return getAuth().onAuthStateChanged(callback);
  }

  async function signIn(email, password) {
    const cred = await getAuth().signInWithEmailAndPassword(String(email || '').trim(), password);
    return cred.user;
  }

  async function signOut() {
    await getAuth().signOut();
  }

  function currentUser() {
    try {
      return getAuth().currentUser;
    } catch {
      return null;
    }
  }

  function requireUser() {
    const user = currentUser();
    if (!user) {
      const err = new Error('Faça login para continuar.');
      err.code = 'auth/required';
      throw err;
    }
    return user;
  }

  /** A conta logada é admin da loja? (documento admins/{uid}, ver firestore.rules) */
  async function isStoreAdmin() {
    const user = requireUser();
    const snap = await getDb().collection('admins').doc(user.uid).get();
    return snap.exists;
  }

  async function loadCatalog() {
    const snap = await catalogRef().get();
    if (!snap.exists) return null;
    const data = snap.data() || {};
    return {
      categories: data.categories || [],
      products: data.products || [],
      updatedAt: data.updatedAt || null,
      rev: Number(data.rev) || 0,
    };
  }

  /**
   * Grava o catálogo público e os custos privados na mesma transação,
   * só se ninguém gravou depois da nossa leitura (rev igual).
   * Devolve a nova revisão. Conflito → erro com code 'catalog/conflict'.
   */
  async function saveCatalog(catalog, costs, expectedRev) {
    requireUser();
    const ref = catalogRef();
    return getDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const currentRev = snap.exists ? Number(snap.data()?.rev) || 0 : 0;
      if (currentRev !== (Number(expectedRev) || 0)) {
        const err = new Error('O catálogo foi alterado em outro aparelho.');
        err.code = 'catalog/conflict';
        throw err;
      }
      const nextRev = currentRev + 1;
      tx.set(ref, {
        categories: catalog?.categories || [],
        products: catalog?.products || [],
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        rev: nextRev,
      });
      tx.set(privateRef(), {
        costs: costs || {},
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
      return nextRev;
    });
  }

  async function seedCatalogIfEmpty(seedCatalog) {
    requireUser();
    const snap = await catalogRef().get();
    if (snap.exists) return { seeded: false, catalog: snap.data() };
    const payload = {
      categories: seedCatalog?.categories || [],
      products: seedCatalog?.products || [],
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      rev: 0,
    };
    await catalogRef().set(payload);
    return { seeded: true, catalog: payload };
  }

  function dataUrlToBlob(dataUrl) {
    const parts = String(dataUrl || '').split(',');
    const mime = (parts[0].match(/:(.*?);/) || [])[1] || 'image/jpeg';
    const raw = atob(parts[1] || '');
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) arr[i] = raw.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }

  async function uploadProductImage(
    dataUrlOrBlob,
    { productId, index, fileName, contentType } = {},
  ) {
    requireUser();
    const blob =
      dataUrlOrBlob instanceof Blob ? dataUrlOrBlob : dataUrlToBlob(dataUrlOrBlob);
    const safeId =
      String(productId || 'produto')
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 48) || 'produto';
    const mime = contentType || blob.type || 'image/webp';
    const ext = mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : 'webp';
    const objectName =
      fileName && String(fileName).trim()
        ? String(fileName).replace(/[/\\]/g, '')
        : `${Date.now()}-${index || 0}.${ext}`;
    const path = `${STORAGE_PREFIX}/${safeId}/${objectName}`;
    const ref = getStorage().ref().child(path);
    await ref.put(blob, { contentType: mime });
    return ref.getDownloadURL();
  }

  /** Apaga uma foto do Storage pela URL de download (só fotos de product-images/). */
  async function deleteProductImage(url) {
    requireUser();
    const ref = getStorage().refFromURL(url);
    if (!ref.fullPath.startsWith(`${STORAGE_PREFIX}/`)) return;
    await ref.delete();
  }

  return {
    CATALOG_DOC_PATH,
    PRIVATE_DOC_PATH,
    isConfigured,
    ensureApp,
    getAuth,
    getDb,
    getStorage,
    onAuth,
    signIn,
    signOut,
    currentUser,
    requireUser,
    isStoreAdmin,
    loadCatalog,
    loadPrivate,
    saveCatalog,
    seedCatalogIfEmpty,
    uploadProductImage,
    deleteProductImage,
  };
})();
