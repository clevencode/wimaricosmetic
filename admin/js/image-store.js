/**
 * Fotos dos produtos — Cloudflare R2 via Worker (cloudflare/worker.js).
 * Endereço do Worker: VITRINE_CONFIG.imagesBaseUrl (js/config.js).
 * Enviar/apagar exige login de admin: o Worker recebe o ID token do Firebase.
 */
window.WimariImages = (() => {
  function baseUrl() {
    return String(window.VITRINE_CONFIG?.imagesBaseUrl || '').trim().replace(/\/+$/, '');
  }

  function isConfigured() {
    return Boolean(baseUrl());
  }

  async function authHeaders() {
    const token = await window.WimariFirebase.idToken();
    return { Authorization: `Bearer ${token}` };
  }

  async function readError(res, fallback) {
    try {
      const data = await res.json();
      return data?.error || fallback;
    } catch {
      return fallback;
    }
  }

  /** Envia a foto e devolve a URL pública. */
  async function upload(blob, { productId, fileName, contentType } = {}) {
    if (!isConfigured()) {
      throw new Error('Envio de fotos não configurado (imagesBaseUrl em js/config.js).');
    }
    const safeId = String(productId || 'produto').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'produto';
    const safeName = String(fileName || `${Date.now()}.webp`).replace(/[^a-zA-Z0-9._-]/g, '');
    const res = await fetch(`${baseUrl()}/images/${safeId}/${safeName}`, {
      method: 'PUT',
      headers: { ...(await authHeaders()), 'Content-Type': contentType || blob.type || 'image/webp' },
      body: blob,
    });
    if (!res.ok) throw new Error(await readError(res, 'Falha ao enviar a foto'));
    const data = await res.json();
    return data.url;
  }

  /** Só apaga fotos guardadas no nosso Worker (fotos externas, ex. seed, ficam como estão). */
  function isOwnImage(url) {
    return isConfigured() && String(url || '').startsWith(`${baseUrl()}/images/`);
  }

  async function remove(url) {
    if (!isOwnImage(url)) return;
    const res = await fetch(url, { method: 'DELETE', headers: await authHeaders() });
    if (!res.ok) throw new Error(await readError(res, 'Falha ao apagar a foto'));
  }

  /**
   * Apaga as fotos que nenhum produto do catálogo usa mais.
   * Melhor esforço: falhas ficam só no console (a foto órfã não quebra nada).
   */
  async function deleteUnused(urls, products) {
    const inUse = new Set();
    (products || []).forEach((p) => (p.images || []).forEach((u) => inUse.add(u)));
    const targets = [...new Set(urls || [])].filter((u) => u && !inUse.has(u) && isOwnImage(u));
    await Promise.all(
      targets.map((url) =>
        remove(url).catch((err) => console.warn('[WimariImages] Não foi possível apagar a foto', url, err))
      )
    );
  }

  return { isConfigured, upload, deleteUnused };
})();
