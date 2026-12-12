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
    // E-mails do Firebase (redefinição de senha, confirmação) em português.
    auth.languageCode = 'pt-BR';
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

  /** Volta ao admin depois de clicar no link do e-mail (domínio precisa estar autorizado). */
  function adminContinueSettings() {
    return { url: `${window.location.origin}/admin/`, handleCodeInApp: false };
  }

  /**
   * Login com e-mail e senha (Firebase Auth). Quem é admin decide-o `admins/{e-mail}`.
   * Conta nova: ver signUpWithPassword (primeiro acesso, só com convite em admins/).
   */
  async function signInWithPassword(email, password) {
    const cred = await getAuth().signInWithEmailAndPassword(String(email).trim(), password);
    return cred.user;
  }

  /**
   * Primeiro acesso: a própria cliente cria a conta e a senha. Só entra quem
   * tem convite (documento admins/{e-mail}), conferido depois de confirmar o e-mail.
   */
  async function signUpWithPassword(email, password) {
    const cred = await getAuth().createUserWithEmailAndPassword(String(email).trim(), password);
    return cred.user;
  }

  /**
   * Envia o link de redefinição. A página de nova senha é a do próprio Firebase
   * (/__/auth/action). Conta inexistente não gera erro visível (anti-enumeração).
   */
  async function sendPasswordReset(email) {
    try {
      await getAuth().sendPasswordResetEmail(String(email).trim(), adminContinueSettings());
    } catch (err) {
      if (err?.code === 'auth/user-not-found') return;
      throw err;
    }
  }

  async function sendEmailVerification() {
    await requireUser().sendEmailVerification(adminContinueSettings());
  }

  /**
   * Relê a conta depois que ela confirmou o e-mail noutro separador e renova o
   * token: as regras e o Worker leem `email_verified` do token, não do objeto user.
   */
  async function refreshUser() {
    const user = requireUser();
    await user.reload();
    await user.getIdToken(true);
    return getAuth().currentUser;
  }

  /** Troca de senha: o Firebase exige reautenticação com a senha atual. */
  async function changePassword(currentPassword, newPassword) {
    const user = requireUser();
    const credential = firebase.auth.EmailAuthProvider.credential(user.email, currentPassword);
    await user.reauthenticateWithCredential(credential);
    await user.updatePassword(newPassword);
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

  /** Admin = documento admins/{e-mail da conta} (regras: firebase/firestore.rules). */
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
    signInWithPassword,
    signUpWithPassword,
    sendPasswordReset,
    sendEmailVerification,
    refreshUser,
    changePassword,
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
