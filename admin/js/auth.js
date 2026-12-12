/**
 * Auth admin Wimari — e-mail e senha no Firebase Auth.
 * Recuperação, confirmação de e-mail e troca de senha: SDK do Firebase.
 */
window.AdminAuth = (() => {
  function fb() {
    return window.WimariFirebase;
  }

  function isReady() {
    return Boolean(fb()?.isConfigured?.());
  }

  function requireReady() {
    if (!isReady()) throw new Error('Firebase não configurado.');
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

  async function signIn(email, password) {
    requireReady();
    return fb().signInWithPassword(email, password);
  }

  async function signUp(email, password) {
    requireReady();
    return fb().signUpWithPassword(email, password);
  }

  async function sendPasswordReset(email) {
    requireReady();
    return fb().sendPasswordReset(email);
  }

  async function sendEmailVerification() {
    requireReady();
    return fb().sendEmailVerification();
  }

  async function refreshUser() {
    requireReady();
    return fb().refreshUser();
  }

  async function changePassword(currentPassword, newPassword) {
    requireReady();
    return fb().changePassword(currentPassword, newPassword);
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

  return {
    isReady,
    onAuth,
    signIn,
    signUp,
    sendPasswordReset,
    sendEmailVerification,
    refreshUser,
    changePassword,
    signOut,
    isStoreAdmin,
    currentUser,
  };
})();
