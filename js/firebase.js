/**
 * Init Firebase Wimari (Auth + Firestore). Fotos: Cloudflare R2 (admin/js/image-store.js).
 * Config: js/firebase-config.js (gerado por scripts/setup-firebase.mjs)
 * Setup: firebase/SETUP.md
 */
window.WimariFirebase = (() => {
  const CATALOG_DOC_PATH = { collection: 'catalog', id: 'main' };
  // Dados só da loja (preço de custo): leitura/escrita apenas com login — ver firestore.rules.
  const PRIVATE_DOC_PATH = { collection: 'catalog_private', id: 'main' };

  let app = null;
  let auth = null;
  let db = null;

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
    const messagingSenderId = cleanEnv(merged.messagingSenderId) || undefined;
    return { apiKey, authDomain, projectId, appId, messagingSenderId };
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

  /**
   * Login Google (fluxo web do BiblosApp — consumerFirebaseAuth.ts):
   * popup com escolha de conta. Quem é admin decide-o `admins/{e-mail}`.
   */
  async function signInWithGoogle() {
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const cred = await getAuth().signInWithPopup(provider);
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

  /** ID token da sessão (o Worker das fotos usa-o para confirmar o admin). */
  async function idToken() {
    return requireUser().getIdToken();
  }

  /** Admin = documento admins/{e-mail da conta Google} (regras: firebase/firestore.rules). */
  async function isStoreAdmin() {
    const email = String(requireUser().email || '').toLowerCase();
    if (!email) return false;
    const snap = await getDb().collection('admins').doc(email).get();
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

  return {
    CATALOG_DOC_PATH,
    PRIVATE_DOC_PATH,
    isConfigured,
    ensureApp,
    getAuth,
    getDb,
    onAuth,
    signInWithGoogle,
    signOut,
    currentUser,
    requireUser,
    isStoreAdmin,
    loadCatalog,
    loadPrivate,
    saveCatalog,
    seedCatalogIfEmpty,
    idToken,
  };
})();
