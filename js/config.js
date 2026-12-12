window.VITRINE_CONFIG = {
  brandName: 'Wimari',
  brandTagline: 'cosmeticos & Perfumaria',
  whatsappNumber: '555194657868',
  shareBaseUrl: typeof window !== 'undefined' ? window.location.origin + window.location.pathname : '',
  /** Worker Cloudflare das fotos (cloudflare/README.md), ex.: https://wimari-images.<conta>.workers.dev */
  imagesBaseUrl: 'https://wimari-images.clevypetit.workers.dev',
  /**
   * Partes opcionais do produto. Desligado = some do formulário do admin e da vitrine;
   * os dados já salvos continuam guardados. Para reativar, troque para true.
   */
  features: {
    /** Destaques (Vegano, Vitamina C…) — campo `actives` */
    productHighlights: false,
  },
};
