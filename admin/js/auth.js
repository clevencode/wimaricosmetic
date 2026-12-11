/**
 * Auth admin Wimari — login Google no Firebase (Web app dedicada).
 */
window.AdminAuth = (() => {
  function fb() {
    return window.WimariFirebase;
  }

  function isReady() {
    return Boolean(fb()?.isConfigured?.());
  }

  function onAuth(callback) {
    if (!isReady()) {
      callback(null);
      return () => {};
    }
    try {
      fb().ensureApp();
      return fb().onAuth(callback);
    } catch {
      callback(null);
      return () => {};
    }
  }

  async function signInWithGoogle() {
    if (!isReady()) throw new Error('Firebase não configurado.');
    return fb().signInWithGoogle();
  }

  async function signOut() {
    if (!isReady()) return;
    await fb().signOut();
  }

  async function isStoreAdmin() {
    return fb().isStoreAdmin();
  }

  function currentUser() {
    try {
      return fb()?.currentUser?.() ?? null;
    } catch {
      return null;
    }
  }

  return { isReady, onAuth, signInWithGoogle, signOut, isStoreAdmin, currentUser };
})();
