const MAX_PHOTOS = 5;
// Ordem visual dos campos com erro (para rolar até o primeiro).
const FORM_FIELD_ORDER = ['photos', 'name', 'ref', 'description', 'price', 'cost'];

const MIN_PASSWORD_LENGTH = 8;

/** Galeria com pastas (computador): miniaturas de ~256 px, 120 por página. */
const GALLERY_THUMB = 256;
const GALLERY_PAGE = 120;
// Fonte da galeria fora do estado Alpine (não precisa de ser reativa).
let gallerySource = null;
const LAST_EMAIL_KEY = 'wimari_admin_email';
const VERIFY_RESEND_COOLDOWN_S = 60;

/**
 * Modo de teste da interface: só em localhost, com ?teste na URL. Entra sem conta,
 * com produtos de exemplo, e nada é gravado (Firestore e fotos ficam simulados).
 */
const PREVIEW_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const PREVIEW_ALLOWED =
  PREVIEW_HOSTS.includes(window.location.hostname) || window.location.hostname.endsWith('.localhost');
const PREVIEW_REQUESTED = new URLSearchParams(window.location.search).has('teste');
const PREVIEW_CATALOG_PATH = '../dev/catalogo-teste.json';

/**
 * Códigos Firebase Auth → mensagem. Credencial errada tem sempre a mesma
 * mensagem, para não revelar se o e-mail tem conta.
 */
const AUTH_ERROR_MESSAGES = {
  'auth/invalid-credential': 'E-mail ou senha incorretos.',
  'auth/invalid-login-credentials': 'E-mail ou senha incorretos.',
  'auth/wrong-password': 'E-mail ou senha incorretos.',
  'auth/user-not-found': 'E-mail ou senha incorretos.',
  'auth/invalid-email': 'E-mail inválido.',
  'auth/missing-email': 'Digite o e-mail.',
  'auth/missing-password': 'Digite a senha.',
  'auth/email-already-in-use': 'Este e-mail já tem conta. Use “Entrar” ou “Esqueci minha senha”.',
  'auth/user-disabled': 'Esta conta foi desativada. Fale com o responsável pelo site.',
  'auth/weak-password': `Senha fraca: use pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`,
  'auth/password-does-not-meet-requirements': 'A senha não atende aos requisitos de segurança.',
  'auth/requires-recent-login': 'Por segurança, saia, entre de novo e repita a troca.',
  'auth/operation-not-allowed': 'Login com e-mail e senha não está ativado no Firebase.',
  'auth/too-many-requests': 'Muitas tentativas. Aguarde alguns minutos e tente de novo.',
  'auth/network-request-failed': 'Sem conexão. Confira a internet e tente de novo.',
  'auth/unauthorized-domain': 'Domínio não autorizado no Firebase Auth.',
  'auth/unauthorized-continue-uri': 'Domínio não autorizado no Firebase Auth.',
};

/** Código auth/* do erro (do campo `code` ou do texto da mensagem). */
function extractAuthCode(err) {
  if (!err || typeof err !== 'object') return null;
  const code = typeof err.code === 'string' ? err.code.trim().toLowerCase() : '';
  if (code) return code;
  const match = /auth\/[a-z0-9-]+/i.exec(String(err.message || ''));
  return match ? match[0].toLowerCase() : null;
}

document.addEventListener('alpine:init', () => {
  Alpine.data('adminApp', () => ({
    loading: true,
    error: null,
    feedback: '',
    feedbackTimer: null,
    confirmDialog: null,

    authReady: false,
    authUser: null,
    authError: '',
    authNotice: '',
    authBusy: false,
    // signup | login | forgot | verify
    authScreen: 'login',
    loginEmail: '',
    loginPassword: '',
    signupConfirm: '',
    showPassword: false,
    pendingUser: null,
    verifyCooldown: 0,
    verifySent: false,
    verifyTimer: null,
    previewMode: false,
    previewAllowed: PREVIEW_ALLOWED,

    // Perfil → alterar senha
    pwCurrent: '',
    pwNew: '',
    pwConfirm: '',
    pwBusy: false,
    pwOpen: false,
    pwError: '',
    resetLinkBusy: false,

    view: 'home',
    navTab: 'home',

    categories: [],
    products: [],
    source: 'seed',

    searchQuery: '',
    statusFilter: 'all',
    categoryFilter: 'all',
    sortBy: 'recent',
    filterMenuOpen: false,

    // Gravação rápida (estoque / disponibilidade direto na lista)
    saveState: 'idle', // idle | pending | saving | saved | error
    saveTimer: null,
    saveInFlight: false,
    saveQueued: false,

    editingId: null,
    editingWasDraft: true,
    formMenuOpen: false,

    // Formulário de produto (criar + editar)
    createForm: null,
    formSnapshot: '',
    formErrors: {},
    formBusy: false,
    skuManual: false,
    priceText: '',
    costText: '',
    priceOnRequest: false,
    originalImages: [],
    sessionUploads: [],
    photoJobs: [],
    photoQueueRunning: false,
    photoDropActive: false,
    // Galeria com pastas (só computador)
    gallery: {
      open: false,
      phase: 'loading', // loading | connect | permission | ready
      label: '',
      folderName: '',
      albums: [],
      albumId: '__all__',
      ids: [],
      shown: GALLERY_PAGE,
      picked: [],
      thumbs: {},
      failed: {},
      busy: '',
      notice: '',
    },
    dragIndex: null,
    activeOptions: window.CatalogStore?.ACTIVE_OPTIONS || [],
    showHighlights: window.VITRINE_CONFIG?.features?.productHighlights === true,
    showUsage: window.VITRINE_CONFIG?.features?.productUsage === true,
    showComposition: window.VITRINE_CONFIG?.features?.productComposition === true,
    showSpecs: window.VITRINE_CONFIG?.features?.productSpecs === true,
    showCost: window.VITRINE_CONFIG?.features?.costPrice === true,
    allowPriceOnRequest: window.VITRINE_CONFIG?.features?.priceOnRequest === true,
    badgeOptions: ['Novo', 'Mais vendido', 'Promoção', 'Sob encomenda', 'Edição limitada'],

    async init() {
      window.addEventListener('beforeunload', (event) => {
        const listUnsaved = this.saveState === 'pending' || this.saveState === 'saving';
        const formUnsaved = this.view === 'create' && this.isFormDirty;
        if (listUnsaved || formUnsaved) {
          event.preventDefault();
          event.returnValue = '';
        }
      });
      this.activeOptions = window.CatalogStore?.ACTIVE_OPTIONS || [];

      if (!window.AdminAuth?.isReady?.()) {
        this.error =
          'Firebase não configurado. Rode scripts/setup-firebase.mjs com o projeto da Wimari — ver firebase/SETUP.md';
        this.authReady = true;
        this.loading = false;
        return;
      }

      if (PREVIEW_ALLOWED && PREVIEW_REQUESTED) {
        await this.enterPreview();
        return;
      }

      try {
        this.loginEmail = localStorage.getItem(LAST_EMAIL_KEY) || '';
      } catch {
        /* localStorage indisponível: segue sem lembrar o e-mail */
      }
      // Primeira vez neste aparelho (nenhum e-mail lembrado) → Criar conta.
      this.authScreen = this.loginEmail ? 'login' : 'signup';

      window.AdminAuth.onAuth((user) => this.handleAuthUser(user));
    },

    async handleAuthUser(user) {
      this.authReady = true;
      if (!user) {
        this.authUser = null;
        this.pendingUser = null;
        if (this.authScreen === 'verify') this.authScreen = 'login';
        this.categories = [];
        this.products = [];
        this.loading = false;
        this.error = null;
        return;
      }
      // Regras do Firestore e Worker das fotos exigem e-mail confirmado.
      if (!user.emailVerified) {
        this.authUser = null;
        this.pendingUser = user;
        this.authScreen = 'verify';
        this.loading = false;
        this.autoSendVerification(user);
        return;
      }
      this.pendingUser = null;
      if (!(await this.confirmStoreAdmin())) return;
      this.authUser = user;
      this.authScreen = 'login';
      this.loginPassword = '';
      await this.loadCatalog();
    },

    /** Modo de teste local: sem conta, com dados de exemplo e gravações simuladas. */
    async enterPreview() {
      this.previewMode = true;
      this.authUser = { email: 'modo-teste@localhost', emailVerified: true };
      this.authReady = true;
      this.loading = true;
      const store = window.CatalogStore;
      if (store) store.saveCatalog = async () => {};
      if (window.WimariImages) {
        window.WimariImages.upload = async (blob) => URL.createObjectURL(blob);
        window.WimariImages.deleteUnused = async () => {};
      }
      try {
        const res = await fetch(PREVIEW_CATALOG_PATH, { cache: 'no-store' });
        const catalog = res.ok ? await res.json() : { categories: [], products: [] };
        this.categories = catalog.categories || [];
        this.products = catalog.products || [];
      } catch {
        this.categories = [];
        this.products = [];
      }
      this.source = 'preview';
      this.loading = false;
    },

    openPreview() {
      if (!PREVIEW_ALLOWED) return;
      window.location.search = '?teste';
    },

    /** Só contas listadas em admins/{e-mail} entram; as outras saem na hora. */
    async confirmStoreAdmin() {
      const user = window.AdminAuth.currentUser();
      const email = String(user?.email || '').toLowerCase() || 'desta conta';
      let allowed = false;
      // Sem convite: não existe o documento admins/{e-mail} no Firestore.
      let message = `O e-mail ${email} não tem convite para o admin da loja. Peça ao responsável pelo site para liberar este e-mail.`;
      try {
        allowed = await window.AdminAuth.isStoreAdmin();
      } catch (err) {
        console.warn('[admin] Falha ao verificar acesso', err);
        if (err?.code === 'permission-denied') {
          // As regras só deixam ler o convite com o e-mail confirmado.
          message = user?.emailVerified
            ? `Não foi possível conferir o convite de ${email}. Saia, entre de novo e tente outra vez.`
            : `O e-mail ${email} ainda não foi confirmado. Entre de novo para receber o link de confirmação.`;
        } else {
          message = 'Não foi possível verificar o acesso. Confira a internet e tente de novo.';
        }
      }
      if (allowed) return true;
      this.authError = message;
      await window.AdminAuth.signOut();
      return false;
    },

    get isLoggedIn() {
      return Boolean(this.authUser);
    },

    setAuthScreen(screen) {
      this.authScreen = screen;
      this.authError = '';
      this.authNotice = '';
      this.showPassword = false;
      this.loginPassword = '';
      this.signupConfirm = '';
    },

    rememberEmail(email) {
      try {
        localStorage.setItem(LAST_EMAIL_KEY, email);
      } catch {
        /* ignora */
      }
    },

    async login() {
      this.authError = '';
      this.authNotice = '';
      const email = this.loginEmail.trim();
      if (!email) return (this.authError = 'Digite o e-mail.');
      if (!this.loginPassword) return (this.authError = 'Digite a senha.');
      this.authBusy = true;
      try {
        await window.AdminAuth.signIn(email, this.loginPassword);
        this.rememberEmail(email);
      } catch (err) {
        this.authError = this.authErrorMessage(err);
      } finally {
        this.authBusy = false;
      }
    },

    get signupChecks() {
      return {
        length: this.loginPassword.length >= MIN_PASSWORD_LENGTH,
        match: this.loginPassword !== '' && this.loginPassword === this.signupConfirm,
      };
    },

    /** Primeiro acesso: cria a conta; em seguida vem a confirmação do e-mail. */
    async signUp() {
      this.authError = '';
      this.authNotice = '';
      const email = this.loginEmail.trim();
      if (!email) return (this.authError = 'Digite o e-mail.');
      if (!this.signupChecks.length) return (this.authError = `A senha precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`);
      if (!this.signupChecks.match) return (this.authError = 'A confirmação não é igual à senha.');
      this.authBusy = true;
      try {
        await window.AdminAuth.signUp(email, this.loginPassword);
        this.rememberEmail(email);
        this.loginPassword = '';
        this.signupConfirm = '';
      } catch (err) {
        this.authError = this.authErrorMessage(err);
      } finally {
        this.authBusy = false;
      }
    },

    /** Mesmo aviso exista a conta ou não (anti-enumeração de e-mails). */
    async requestPasswordReset() {
      this.authError = '';
      this.authNotice = '';
      const email = this.loginEmail.trim();
      if (!email) return (this.authError = 'Digite o e-mail da conta.');
      this.authBusy = true;
      try {
        await window.AdminAuth.sendPasswordReset(email);
        this.rememberEmail(email);
        this.authNotice =
          'Se este e-mail tiver acesso ao admin, enviamos um link para criar uma nova senha. Confira também o spam.';
      } catch (err) {
        this.authError = this.authErrorMessage(err);
      } finally {
        this.authBusy = false;
      }
    },

    startVerifyCooldown(seconds = VERIFY_RESEND_COOLDOWN_S) {
      this.verifyCooldown = seconds;
      clearInterval(this.verifyTimer);
      this.verifyTimer = setInterval(() => {
        this.verifyCooldown -= 1;
        if (this.verifyCooldown <= 0) clearInterval(this.verifyTimer);
      }, 1000);
    },

    verifySentKey(user) {
      return `wimari_verify_sent_${user?.uid || ''}`;
    },

    /**
     * Ao chegar na tela, envia o link sozinho — uma vez por intervalo, mesmo
     * recarregando a página (evita e-mails repetidos e o limite do Firebase).
     */
    async autoSendVerification(user) {
      let last = 0;
      try {
        last = Number(sessionStorage.getItem(this.verifySentKey(user))) || 0;
      } catch {
        /* sem sessionStorage: envia na mesma */
      }
      const elapsed = Math.floor((Date.now() - last) / 1000);
      if (last && elapsed < VERIFY_RESEND_COOLDOWN_S) {
        this.verifySent = true;
        this.startVerifyCooldown(VERIFY_RESEND_COOLDOWN_S - elapsed);
        return;
      }
      await this.resendVerification();
    },

    async resendVerification() {
      if (this.verifyCooldown > 0 || this.authBusy) return;
      this.authError = '';
      this.authNotice = '';
      this.authBusy = true;
      try {
        await window.AdminAuth.sendEmailVerification();
        this.verifySent = true;
        try {
          sessionStorage.setItem(this.verifySentKey(this.pendingUser), String(Date.now()));
        } catch {
          /* ignora */
        }
        this.startVerifyCooldown();
      } catch (err) {
        const code = extractAuthCode(err);
        this.authError =
          code && AUTH_ERROR_MESSAGES[code]
            ? AUTH_ERROR_MESSAGES[code]
            : 'Não foi possível enviar o link. Tente de novo em instantes.';
      } finally {
        this.authBusy = false;
      }
    },

    async checkVerification() {
      this.authError = '';
      this.authNotice = '';
      this.authBusy = true;
      try {
        const user = await window.AdminAuth.refreshUser();
        if (!user?.emailVerified) {
          this.authError = 'O e-mail ainda não foi confirmado. Clique no link que enviamos.';
          return;
        }
        await this.handleAuthUser(user);
      } catch (err) {
        this.authError = this.authErrorMessage(err);
      } finally {
        this.authBusy = false;
      }
    },

    async useAnotherAccount() {
      this.verifySent = false;
      await window.AdminAuth.signOut();
      this.setAuthScreen('login');
    },

    get pwChecks() {
      return {
        length: this.pwNew.length >= MIN_PASSWORD_LENGTH,
        match: this.pwNew !== '' && this.pwNew === this.pwConfirm,
        different: this.pwNew !== '' && this.pwNew !== this.pwCurrent,
      };
    },

    async changePassword() {
      this.pwError = '';
      if (this.previewMode) return this.showFeedback('Modo de teste: a senha não é alterada');
      if (!this.pwCurrent) return (this.pwError = 'Digite a senha atual.');
      const checks = this.pwChecks;
      if (!checks.length) return (this.pwError = `A nova senha precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`);
      if (!checks.match) return (this.pwError = 'A confirmação não é igual à nova senha.');
      if (!checks.different) return (this.pwError = 'A nova senha precisa ser diferente da atual.');
      this.pwBusy = true;
      try {
        await window.AdminAuth.changePassword(this.pwCurrent, this.pwNew);
        this.pwCurrent = '';
        this.pwNew = '';
        this.pwConfirm = '';
        this.pwOpen = false;
        this.showFeedback('Senha alterada');
      } catch (err) {
        const code = extractAuthCode(err);
        this.pwError = ['auth/invalid-credential', 'auth/wrong-password', 'auth/invalid-login-credentials'].includes(code)
          ? 'Senha atual incorreta.'
          : this.authErrorMessage(err);
      } finally {
        this.pwBusy = false;
      }
    },

    openPasswordForm() {
      this.pwOpen = true;
      this.$nextTick(() => document.getElementById('pw-current')?.focus());
    },

    closePasswordForm() {
      this.pwOpen = false;
      this.pwCurrent = '';
      this.pwNew = '';
      this.pwConfirm = '';
      this.pwError = '';
    },

    async sendOwnResetLink() {
      if (this.previewMode) return this.showFeedback('Modo de teste: nenhum e-mail é enviado');
      const email = this.authUser?.email;
      if (!email) return;
      this.resetLinkBusy = true;
      try {
        await window.AdminAuth.sendPasswordReset(email);
        this.showFeedback(`Link enviado para ${email}`, 3600);
      } catch (err) {
        this.showFeedback(this.authErrorMessage(err), 3600);
      } finally {
        this.resetLinkBusy = false;
      }
    },

    /** Mensagem em português para erros do Firebase Auth (tabela no topo do arquivo). */
    authErrorMessage(err) {
      const code = extractAuthCode(err);
      if (code) return AUTH_ERROR_MESSAGES[code] || 'Não foi possível entrar. Tente de novo em instantes.';
      // Erros nossos (ex.: Firebase não configurado) já vêm em português.
      return err?.message || 'Não foi possível entrar. Tente de novo em instantes.';
    },

    async logout() {
      if (this.previewMode) {
        window.location.href = window.location.pathname;
        return;
      }
      await window.AdminAuth.signOut();
      this.view = 'home';
      this.navTab = 'home';
      this.showFeedback('Sessão encerrada');
    },

    async loadCatalog() {
      this.loading = true;
      this.error = null;
      try {
        const store = window.CatalogStore;
        if (!store) throw new Error('CatalogStore não carregou.');
        const { catalog, source, seeded } = await store.loadForAdmin('../data/products.json');
        this.categories = catalog.categories || [];
        this.products = catalog.products || [];
        this.source = source;
        if (seeded) this.showFeedback('Catálogo inicial enviado ao Firebase');
      } catch (err) {
        this.error = err?.message || 'Erro ao carregar catálogo.';
      } finally {
        this.loading = false;
      }
    },

    goHome() {
      this.view = 'home';
      this.navTab = 'home';
    },

    goProducts() {
      this.view = 'products';
      this.navTab = 'products';
    },

    setNav(tab) {
      if (tab !== 'profile' && this.pwOpen) this.closePasswordForm();
      if (tab === 'products') this.goProducts();
      else if (tab === 'profile') this.navTab = 'profile';
      else this.goHome();
    },

    /** Abre a lista já filtrada por um status (atalhos do painel). */
    openProductsWith(status) {
      this.searchQuery = '';
      this.categoryFilter = 'all';
      this.statusFilter = status;
      this.goProducts();
      window.scrollTo(0, 0);
    },

    get dashboardMetrics() {
      const count = (status) => this.products.filter((p) => this.matchesStatus(p, status)).length;
      return [
        { status: 'all', label: 'Produtos', value: this.products.length, tone: 'neutral' },
        { status: 'published', label: 'Publicados', value: count('published'), tone: 'ok' },
        { status: 'drafts', label: 'Rascunhos', value: count('drafts'), tone: 'draft' },
        { status: 'low_stock', label: 'Estoque baixo', value: count('low_stock'), tone: 'warn' },
        { status: 'out_of_stock', label: 'Esgotados', value: count('out_of_stock'), tone: 'danger' },
      ];
    },

    /** Produtos com algo a resolver, do mais urgente ao menos urgente. */
    get attentionItems() {
      const store = window.CatalogStore;
      const items = [];
      this.products.forEach((product) => {
        const draft = store.isDraft(product);
        const gaps = store.publishGaps(product).map((g) => store.PUBLISH_GAP_LABELS[g].replace('Falta ', ''));
        if (!draft && gaps.length) {
          items.push({ product, rank: 0, tone: 'danger', reason: `Na vitrine sem ${gaps.join(' e ')}` });
        } else if (!draft && store.isOutOfStock(product)) {
          items.push({ product, rank: 1, tone: 'danger', reason: 'Esgotado — repor estoque' });
        } else if (!draft && store.isLowStock(product)) {
          items.push({ product, rank: 2, tone: 'warn', reason: `Estoque baixo: ${store.stockOf(product)} un.` });
        } else if (draft) {
          items.push({
            product,
            rank: 3,
            tone: 'draft',
            reason: gaps.length ? `Rascunho — falta ${gaps.join(' e ')}` : 'Rascunho pronto para publicar',
          });
        }
      });
      return items.sort((a, b) => a.rank - b.rank || this.stockOf(a.product) - this.stockOf(b.product));
    },

    hasPhoto(product) {
      return window.CatalogStore.hasPhoto(product);
    },

    isDraft(product) {
      return window.CatalogStore.isDraft(product);
    },

    stockOf(product) {
      return window.CatalogStore.stockOf(product);
    },

    productVolume(product) {
      const specs = product?.specs || [];
      const hit = specs.find((s) => {
        const label = (s.label || '').toLowerCase();
        return label === 'volume' || label === 'conteúdo' || label === 'conteudo';
      });
      return hit?.value?.trim() || '';
    },

    productTitle(product) {
      const volume = this.productVolume(product);
      const name = product?.name?.trim() || 'Sem nome';
      return volume ? `${name} - ${volume}` : name;
    },

    /** Badges de status do card: { key, label, tone } — tone: ok | warn | danger | muted | draft */
    productBadges(product) {
      const store = window.CatalogStore;
      const badges = [];
      if (store.isDraft(product)) {
        badges.push({ key: 'draft', label: 'Rascunho', tone: 'draft' });
      } else {
        const status = store.availabilityStatus(product);
        if (status === 'out_of_stock') badges.push({ key: 'status', label: 'Esgotado', tone: 'danger' });
        else if (status === 'unavailable') badges.push({ key: 'status', label: 'Indisponível', tone: 'muted' });
        else badges.push({ key: 'status', label: 'Na vitrine', tone: 'ok' });
      }
      if (store.isLowStock(product)) {
        badges.push({ key: 'low', label: 'Estoque baixo', tone: 'warn' });
      }
      store.publishGaps(product).forEach((gap) => {
        badges.push({ key: gap, label: store.PUBLISH_GAP_LABELS[gap], tone: 'warn' });
      });
      return badges;
    },

    // —— Filtros, contagens e ordenação ——
    statusFilters: [
      { value: 'all', label: 'Todos' },
      { value: 'published', label: 'Publicados' },
      { value: 'drafts', label: 'Rascunhos' },
      { value: 'low_stock', label: 'Estoque baixo' },
      { value: 'out_of_stock', label: 'Esgotados' },
      { value: 'unavailable', label: 'Indisponíveis' },
    ],

    sortOptions: [
      { value: 'recent', label: 'Mais recentes' },
      { value: 'name', label: 'Nome (A–Z)' },
      { value: 'stock_asc', label: 'Menor estoque' },
      { value: 'price_asc', label: 'Menor preço' },
      { value: 'price_desc', label: 'Maior preço' },
    ],

    matchesStatus(product, status) {
      const store = window.CatalogStore;
      if (status === 'all') return true;
      if (status === 'drafts') return store.isDraft(product);
      if (store.isDraft(product)) return false;
      if (status === 'published') return true;
      if (status === 'low_stock') return store.isLowStock(product);
      if (status === 'out_of_stock') return store.isOutOfStock(product);
      if (status === 'unavailable') {
        return store.isManuallyUnavailable(product) && !store.isOutOfStock(product);
      }
      return true;
    },

    /** Busca + categoria (base para as contagens dos chips de status). */
    get scopedProducts() {
      const q = this.searchQuery.trim().toLowerCase();
      return this.products.filter((p) => {
        if (this.categoryFilter !== 'all' && p.category?.slug !== this.categoryFilter) return false;
        if (!q) return true;
        const name = (p.name || '').toLowerCase();
        const ref = (p.ref || '').toLowerCase();
        return name.includes(q) || ref.includes(q);
      });
    },

    get statusCounts() {
      const counts = {};
      const scoped = this.scopedProducts;
      this.statusFilters.forEach(({ value }) => {
        counts[value] = scoped.filter((p) => this.matchesStatus(p, value)).length;
      });
      return counts;
    },

    get filteredProducts() {
      const list = this.scopedProducts.filter((p) => this.matchesStatus(p, this.statusFilter));
      const price = (p) => (p.price === null || p.price === undefined ? null : Number(p.price));
      const byPrice = (dir) => (a, b) => {
        const pa = price(a);
        const pb = price(b);
        if (pa === null && pb === null) return 0;
        if (pa === null) return 1; // "Sob consulta" sempre no fim
        if (pb === null) return -1;
        return dir * (pa - pb);
      };
      if (this.sortBy === 'name') {
        list.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR'));
      } else if (this.sortBy === 'stock_asc') {
        list.sort((a, b) => this.stockOf(a) - this.stockOf(b));
      } else if (this.sortBy === 'price_asc') {
        list.sort(byPrice(1));
      } else if (this.sortBy === 'price_desc') {
        list.sort(byPrice(-1));
      }
      return list;
    },

    toggleFilterMenu() {
      this.filterMenuOpen = !this.filterMenuOpen;
    },

    closeFilterMenu() {
      this.filterMenuOpen = false;
    },

    setCategoryFilter(slug) {
      this.categoryFilter = slug;
      this.closeFilterMenu();
    },

    setSort(value) {
      this.sortBy = value;
      this.closeFilterMenu();
    },

    get categoryFilterLabel() {
      if (this.categoryFilter === 'all') return '';
      return this.categories.find((c) => c.slug === this.categoryFilter)?.label || this.categoryFilter;
    },

    get hasMenuFilters() {
      return this.categoryFilter !== 'all' || this.sortBy !== 'recent';
    },

    clearAllFilters() {
      this.searchQuery = '';
      this.statusFilter = 'all';
      this.categoryFilter = 'all';
      this.sortBy = 'recent';
    },

    // —— Ações rápidas na lista ——
    adjustStock(product, delta) {
      this.setStock(product, this.stockOf(product) + delta);
    },

    setStock(product, value) {
      const n = Math.max(0, Math.floor(Number(value) || 0));
      if (n === product.stock) return;
      product.stock = n;
      this.scheduleSave();
    },

    async toggleAvailable(product) {
      product.available = product.available === false;
      const name = product.name?.trim() || 'Produto';
      if (product.available && window.CatalogStore.isOutOfStock(product)) {
        this.showFeedback(`“${name}” disponível, mas segue Esgotado até ter estoque`, 3600);
      } else {
        this.showFeedback(product.available ? `“${name}” disponível na vitrine` : `“${name}” marcado como indisponível`);
      }
      await this.flushSave();
    },

    scheduleSave() {
      this.saveState = 'pending';
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => this.flushSave(), 700);
    },

    /** Grava o catálogo; serializa gravações concorrentes. */
    async flushSave() {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
      if (this.saveInFlight) {
        this.saveQueued = true;
        return;
      }
      this.saveInFlight = true;
      this.saveState = 'saving';
      try {
        await this.persist();
        this.saveState = 'saved';
      } catch (err) {
        this.saveState = 'error';
        await this.handleSaveError(err);
      } finally {
        this.saveInFlight = false;
        if (this.saveQueued) {
          this.saveQueued = false;
          await this.flushSave();
        }
      }
    },

    get saveStateLabel() {
      if (this.saveState === 'pending' || this.saveState === 'saving') return 'Salvando…';
      if (this.saveState === 'saved') return 'Alterações salvas';
      if (this.saveState === 'error') return 'Não foi possível salvar';
      return '';
    },

    showFeedback(msg, duration = 2400) {
      this.feedback = msg;
      clearTimeout(this.feedbackTimer);
      this.feedbackTimer = setTimeout(() => {
        this.feedback = '';
      }, duration);
    },

    askConfirm({ title, message, confirmLabel = 'Confirmar', danger = false } = {}) {
      return new Promise((resolve) => {
        this.confirmDialog = {
          title: title || 'Confirmar',
          message: message || '',
          confirmLabel,
          danger: !!danger,
          resolve,
        };
      });
    },

    resolveConfirm(ok) {
      const dialog = this.confirmDialog;
      this.confirmDialog = null;
      if (dialog?.resolve) dialog.resolve(!!ok);
    },

    formatPrice(price) {
      if (price === null || price === undefined || price === '') return 'Sob consulta';
      const n = Number(price);
      if (Number.isNaN(n)) return 'Sob consulta';
      return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    },

    async persist(products = this.products) {
      await window.CatalogStore.saveCatalog({
        categories: this.categories,
        products,
      });
      if (!this.previewMode) this.source = 'firebase';
    },

    /** Conflito (outro aparelho gravou antes) → recarregar; outros erros → aviso. */
    async handleSaveError(err) {
      if (err?.code !== 'catalog/conflict') {
        this.showFeedback(err?.message || 'Falha ao salvar no Firebase', 3600);
        return;
      }
      const reload = await this.askConfirm({
        title: 'Catálogo alterado em outro aparelho',
        message:
          'Alguém salvou mudanças depois que você abriu o admin. Recarregue para ver a versão atual — a sua última alteração não foi salva.',
        confirmLabel: 'Recarregar',
      });
      if (!reload) return;
      this.closeCreate();
      this.saveQueued = false;
      this.saveState = 'idle';
      await this.loadCatalog();
    },

    // —— Formulário de produto (página única: criar + editar) ——
    get isEditing() {
      return Boolean(this.editingId);
    },

    get formTitle() {
      return this.isEditing ? 'Editar produto' : 'Novo produto';
    },

    /** Editar um produto já publicado = salvar; novo ou rascunho = publicar. */
    get isEditingPublished() {
      return this.isEditing && !this.editingWasDraft;
    },

    get formPrimaryLabel() {
      if (this.formBusy) return 'Salvando…';
      if (!this.isEditingPublished) return 'Publicar produto';
      return this.isFormDirty ? 'Salvar alterações' : 'Nenhuma alteração';
    },

    get formStatusLabel() {
      if (!this.isEditing) return 'Novo · ainda não salvo';
      return this.editingWasDraft ? 'Rascunho · fora da vitrine' : 'Publicado · na vitrine';
    },

    // Preço em texto pt-BR ("1.234,56") ↔ número.
    parseMoney(text) {
      const raw = String(text ?? '').replace(/R\$\s?/g, '').trim();
      if (!raw) return null;
      const thousandsOnly = /^\d{1,3}(\.\d{3})+$/.test(raw); // "1.500" = mil e quinhentos
      const normalized =
        raw.includes(',') || thousandsOnly ? raw.replace(/\./g, '').replace(',', '.') : raw;
      const n = Number(normalized);
      return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : NaN;
    },

    formatMoneyText(value) {
      if (value === null || value === undefined || Number.isNaN(value)) return '';
      return Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    },

    normalizeMoneyField(field) {
      const n = this.parseMoney(this[field]);
      if (n !== null && !Number.isNaN(n)) this[field] = this.formatMoneyText(n);
    },

    /** Estado comparável do formulário (para "alterações não salvas"). */
    formFingerprint() {
      if (!this.createForm) return '';
      return JSON.stringify({
        form: this.createForm,
        price: this.priceOnRequest ? null : this.parseMoney(this.priceText),
        cost: this.parseMoney(this.costText),
      });
    },

    get isFormDirty() {
      return Boolean(this.createForm) && this.formFingerprint() !== this.formSnapshot;
    },

    get formMargin() {
      if (!this.showCost) return null;
      const price = this.priceOnRequest ? null : this.parseMoney(this.priceText);
      const cost = this.parseMoney(this.costText);
      if (price === null || cost === null || Number.isNaN(price) || Number.isNaN(cost) || price <= 0) return null;
      const profit = price - cost;
      return {
        pct: ((profit / price) * 100).toFixed(1).replace('.', ','),
        profit: profit.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }),
        negative: profit < 0,
      };
    },

    get formPhotoCount() {
      return (this.createForm?.images || []).length;
    },

    get photoSlotsLeft() {
      return MAX_PHOTOS - this.formPhotoCount - this.photoJobs.filter((j) => j.status !== 'error').length;
    },

    get descriptionLength() {
      return (this.createForm?.shortDescription || '').length;
    },

    get formPriceValid() {
      if (this.priceOnRequest) return true;
      const n = this.parseMoney(this.priceText);
      return n !== null && !Number.isNaN(n) && n > 0;
    },

    /** Itens obrigatórios para publicar. */
    get publishChecklist() {
      const f = this.createForm || {};
      return [
        { key: 'name', label: 'Nome', done: Boolean(String(f.name || '').trim()) },
        { key: 'photos', label: 'Foto', done: (f.images || []).length > 0 },
        { key: 'description', label: 'Descrição', done: Boolean(String(f.shortDescription || '').trim()) },
        { key: 'price', label: 'Preço', done: this.formPriceValid },
      ];
    },

    get publishReadyCount() {
      return this.publishChecklist.filter((i) => i.done).length;
    },

    /** Prévia: o produto como a vitrine o mostraria. */
    get previewProduct() {
      if (!this.createForm) return null;
      return {
        ...this.createForm,
        price: this.priceOnRequest ? null : this.parseMoney(this.priceText),
      };
    },

    previewBadge(product) {
      const store = window.CatalogStore;
      if (!product) return '';
      if (store.isOutOfStock(product)) return 'Esgotado';
      if (store.isManuallyUnavailable(product)) return 'Indisponível';
      return product.badge || '';
    },

    // —— Abrir / fechar ——
    hydrateFormFromProduct(product) {
      const store = window.CatalogStore;
      const form = store.normalizeProduct(store.clone(product));
      const specs = form.specs || [];
      const label = (s) => String(s.label || '').trim().toLowerCase();
      const isVolume = (s) => ['volume', 'conteúdo', 'conteudo'].includes(label(s));
      const isUsage = (s) => label(s) === 'uso';
      const isComposition = (s) => label(s).startsWith('composi');
      form.volume = String(specs.find(isVolume)?.value || '');
      if (!form.usage) form.usage = String(specs.find(isUsage)?.value || '');
      if (!form.composition) form.composition = String(specs.find(isComposition)?.value || '');
      form.extraSpecs = specs
        .filter((s) => !isVolume(s) && !isUsage(s) && !isComposition(s))
        .map((s) => ({ label: String(s.label || ''), value: String(s.value || '') }));
      delete form.specs;
      return form;
    },

    startForm(form, { editingId = null, wasDraft = true } = {}) {
      this.editingId = editingId;
      this.editingWasDraft = wasDraft;
      this.formMenuOpen = false;
      this.createForm = form;
      // Sem a opção "sob consulta", produto antigo sem preço passa a pedir um valor.
      this.priceOnRequest = this.allowPriceOnRequest && editingId ? form.price === null : false;
      this.priceText = this.formatMoneyText(form.price);
      this.costText = this.formatMoneyText(form.costPrice);
      this.skuManual = Boolean(editingId);
      this.formErrors = {};
      this.photoJobs = [];
      this.sessionUploads = [];
      this.originalImages = editingId ? [...(form.images || [])] : [];
      this.formSnapshot = this.formFingerprint();
      this.view = 'create';
      this.navTab = 'products';
      window.scrollTo(0, 0);
    },

    openCreate() {
      const store = window.CatalogStore;
      this.startForm(this.hydrateFormFromProduct(store.createEmptyProduct(this.categories, this.products)));
    },

    openEdit(product) {
      this.startForm(this.hydrateFormFromProduct(product), {
        editingId: product.id,
        wasDraft: window.CatalogStore.isDraft(product),
      });
    },

    /** Abre o formulário de criação com uma cópia do produto em edição. */
    duplicateCurrentProduct() {
      if (this.isFormDirty) {
        this.showFeedback('Salve ou descarte as alterações antes de duplicar', 3200);
        return;
      }
      const store = window.CatalogStore;
      const source = this.products.find((p) => p.id === this.editingId);
      if (!source) return;
      const copy = this.hydrateFormFromProduct(source);
      copy.name = `${(source.name || '').trim() || 'Produto'} (cópia)`;
      copy.id = store.uniqueId(copy.name, this.products);
      copy.ref = store.suggestSku(copy.category?.slug, this.products);
      copy.stock = 0;
      copy.available = true;
      copy.draft = true;
      this.startForm(copy);
      this.formSnapshot = ''; // cópia ainda não salva conta como alteração
      this.showFeedback('Cópia criada — revise e publique', 3000);
    },

    closeCreate() {
      this.createForm = null;
      this.editingId = null;
      this.editingWasDraft = true;
      this.formErrors = {};
      this.photoJobs = [];
      this.sessionUploads = [];
      this.originalImages = [];
      this.formSnapshot = '';
      this.view = 'products';
      this.navTab = 'products';
    },

    async createBack() {
      if (this.formBusy) return;
      if (this.isFormDirty) {
        const ok = await this.askConfirm({
          title: 'Descartar alterações?',
          message: 'As alterações feitas neste produto não serão salvas.',
          confirmLabel: 'Descartar',
          danger: true,
        });
        if (!ok) return;
      }
      // Fotos enviadas nesta edição e não salvas ficariam órfãs no R2.
      window.WimariImages.deleteUnused(this.sessionUploads, this.products);
      this.closeCreate();
    },

    // —— Campos ——
    onSkuInput() {
      this.skuManual = true;
      delete this.formErrors.ref;
    },

    selectCreateCategory(slug) {
      if (!this.createForm) return;
      const cat = this.categories.find((c) => c.slug === slug);
      if (!cat) return;
      this.createForm.category = { slug: cat.slug, label: cat.label };
      if (!this.skuManual) {
        this.createForm.ref = window.CatalogStore.suggestSku(cat.slug, this.products);
      }
    },

    setBadge(value) {
      this.createForm.badge = value || null;
    },

    toggleActive(label) {
      if (!this.createForm) return;
      const list = this.createForm.actives || [];
      this.createForm.actives = list.includes(label) ? list.filter((l) => l !== label) : [...list, label];
    },

    isActiveSelected(label) {
      return (this.createForm?.actives || []).includes(label);
    },

    addExtraSpec() {
      this.createForm.extraSpecs.push({ label: '', value: '' });
    },

    removeExtraSpec(index) {
      this.createForm.extraSpecs.splice(index, 1);
    },

    bumpStock(delta) {
      if (!this.createForm) return;
      this.createForm.stock = Math.max(0, (Number(this.createForm.stock) || 0) + delta);
    },

    togglePriceOnRequest() {
      if (!this.allowPriceOnRequest) return;
      this.priceOnRequest = !this.priceOnRequest;
      delete this.formErrors.price;
    },

    // —— Fotos ——
    removeCreateImage(index) {
      this.createForm.images.splice(index, 1);
    },

    moveCreateImage(from, to) {
      const imgs = this.createForm.images;
      if (to < 0 || to >= imgs.length || from === to) return;
      const [item] = imgs.splice(from, 1);
      imgs.splice(to, 0, item);
    },

    makeCover(index) {
      this.moveCreateImage(index, 0);
      this.showFeedback('Foto definida como capa');
    },

    onPhotoDragStart(index, event) {
      this.dragIndex = index;
      event.dataTransfer.effectAllowed = 'move';
    },

    onPhotoDragOver(event) {
      event.preventDefault();
      this.photoDropActive = this.dragIndex === null;
    },

    onPhotoDrop(event, targetIndex = null) {
      event.preventDefault();
      this.photoDropActive = false;
      if (this.dragIndex !== null) {
        if (targetIndex !== null) this.moveCreateImage(this.dragIndex, targetIndex);
        this.dragIndex = null;
        return;
      }
      this.addPhotoFiles(Array.from(event.dataTransfer?.files || []));
    },

    /** Computador: galeria com pastas. Celular/tablet: seletor padrão do aparelho. */
    openPhotoPicker() {
      if (this.photoSlotsLeft <= 0) return;
      if (!window.WimariGallery?.isDesktop()) {
        this.$refs.photoInput?.click();
        return;
      }
      this.openGallery();
    },

    async openGallery() {
      const G = window.WimariGallery;
      Object.assign(this.gallery, { open: true, phase: 'loading', picked: [], notice: '', busy: '' });
      try {
        // Ainda dentro do clique: pode pedir de novo a permissão da pasta ligada.
        const r = await G.reopenLinkedFolder(true).catch(() => 'needs-permission');
        if (r === 'needs-permission') {
          this.gallery.folderName = (await G.linkedFolderName()) || '';
          this.gallery.phase = 'permission';
        } else if (r) {
          await this.adoptGallery(r);
        } else if (G.rememberedFolder()) {
          await this.adoptGallery(G.rememberedFolder());
        } else {
          this.gallery.phase = 'connect';
        }
      } catch (err) {
        this.gallery.notice = err?.message || 'Não foi possível abrir a pasta.';
        this.gallery.phase = 'connect';
      }
    },

    async adoptGallery(source) {
      if (gallerySource && gallerySource !== source) gallerySource.dispose();
      gallerySource = source;
      this.gallery.label = source.label;
      this.gallery.thumbs = {};
      this.gallery.failed = {};
      this.gallery.picked = [];
      this.gallery.albums = await source.albums();
      await this.selectGalleryAlbum(window.WimariGallery.ALL_ID);
      this.gallery.phase = 'ready';
    },

    async selectGalleryAlbum(albumId) {
      if (!gallerySource) return;
      this.gallery.albumId = albumId;
      this.gallery.shown = GALLERY_PAGE;
      this.gallery.ids = await gallerySource.items(albumId);
      this.$nextTick(() => this.$refs.galleryGrid?.scrollTo?.({ top: 0 }));
    },

    get galleryVisibleIds() {
      return this.gallery.ids.slice(0, this.gallery.shown);
    },

    galleryShowMore() {
      if (this.gallery.shown < this.gallery.ids.length) this.gallery.shown += GALLERY_PAGE;
    },

    /** Miniatura só é pedida quando a célula entra no ecrã. */
    observeGalleryThumb(el, id) {
      const io = new IntersectionObserver(
        (entries) => {
          if (!entries.some((e) => e.isIntersecting)) return;
          io.disconnect();
          if (this.gallery.thumbs[id] || !gallerySource) return;
          gallerySource.thumb(id, GALLERY_THUMB).then(
            (url) => {
              this.gallery.thumbs[id] = url;
            },
            () => {
              this.gallery.failed[id] = true;
            }
          );
        },
        { root: this.$refs.galleryGrid || null, rootMargin: '300px' }
      );
      io.observe(el);
    },

    galleryPickIndex(id) {
      return this.gallery.picked.indexOf(id);
    },

    toggleGalleryPick(id) {
      const i = this.gallery.picked.indexOf(id);
      if (i >= 0) {
        this.gallery.picked.splice(i, 1);
        return;
      }
      const room = this.photoSlotsLeft;
      if (this.gallery.picked.length >= room) {
        this.gallery.notice = `Só cabem mais ${room} foto(s) neste produto (limite de ${MAX_PHOTOS}).`;
        return;
      }
      this.gallery.notice = '';
      this.gallery.picked.push(id);
    },

    async confirmGallery() {
      if (!gallerySource || !this.gallery.picked.length) return;
      this.gallery.busy = 'Preparando fotos…';
      try {
        const files = await Promise.all(this.gallery.picked.map((id) => gallerySource.file(id)));
        this.closeGallery();
        this.addPhotoFiles(files);
      } catch (err) {
        this.gallery.notice = err?.message || 'Não foi possível ler as fotos.';
      } finally {
        this.gallery.busy = '';
      }
    },

    /** Ligar uma pasta: Chrome/Edge lembram dela; outros navegadores só nesta sessão. */
    async chooseGalleryFolder() {
      const G = window.WimariGallery;
      if (!G.canLinkFolder) {
        this.$refs.galleryFolderInput?.click();
        return;
      }
      this.gallery.busy = 'Lendo a pasta…';
      try {
        const source = await G.linkFolder();
        if (source) await this.adoptGallery(source);
      } catch (err) {
        this.gallery.notice = err?.message || 'Não foi possível ler a pasta.';
      } finally {
        this.gallery.busy = '';
      }
    },

    async allowGalleryFolder() {
      this.gallery.busy = 'Lendo a pasta…';
      try {
        const r = await window.WimariGallery.reopenLinkedFolder(true);
        if (r && r !== 'needs-permission') await this.adoptGallery(r);
        else this.gallery.phase = 'connect';
      } catch {
        this.gallery.phase = 'connect';
      } finally {
        this.gallery.busy = '';
      }
    },

    async onGalleryFolderInput(event) {
      const files = Array.from(event.target?.files || []);
      event.target.value = '';
      const source = window.WimariGallery.folderFromFiles(files);
      if (!source) {
        this.gallery.notice = 'Nenhuma foto encontrada nesta pasta.';
        return;
      }
      await this.adoptGallery(source);
    },

    async changeGalleryFolder() {
      await window.WimariGallery.forgetFolder();
      this.chooseGalleryFolder();
    },

    /** Arquivos soltos pelo seletor do sistema (alternativa à pasta). */
    pickLooseFiles() {
      this.closeGallery();
      this.$refs.photoInput?.click();
    },

    closeGallery() {
      this.gallery.open = false;
      this.gallery.picked = [];
      this.gallery.notice = '';
    },

    get galleryAlbumName() {
      return this.gallery.albums.find((a) => a.id === this.gallery.albumId)?.name || '';
    },

    onPhotoFilesSelected(event) {
      const files = Array.from(event.target?.files || []);
      event.target.value = '';
      this.addPhotoFiles(files);
    },

    addPhotoFiles(files) {
      if (!files.length || !this.createForm) return;
      const images = files.filter((f) => String(f.type || '').startsWith('image/'));
      if (images.length < files.length) this.showFeedback('Alguns arquivos não são imagens e foram ignorados.', 3200);
      const room = this.photoSlotsLeft;
      if (room <= 0) {
        this.showFeedback(`Limite de ${MAX_PHOTOS} fotos`);
        return;
      }
      if (images.length > room) this.showFeedback(`Só cabem mais ${room} foto(s) — limite de ${MAX_PHOTOS}.`, 3200);
      images.slice(0, room).forEach((file) => {
        this.photoJobs.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, file, status: 'queued', message: '' });
      });
      delete this.formErrors.photos;
      this.runPhotoQueue();
    },

    /** Processa as fotos uma a uma (otimizar → enviar), com estado por foto. */
    async runPhotoQueue() {
      if (this.photoQueueRunning) return;
      const optimize = window.WimariImageOptimize?.optimizeProductImage;
      if (!optimize) {
        this.showFeedback('Otimizador de imagens não carregou.');
        return;
      }
      this.photoQueueRunning = true;
      try {
        let job;
        while ((job = this.photoJobs.find((j) => j.status === 'queued')) && this.createForm) {
          const form = this.createForm;
          try {
            job.status = 'processing';
            const optimized = await optimize(job.file);
            job.status = 'uploading';
            const url = await window.WimariImages.upload(optimized.blob, {
              productId: form.id,
              index: form.images.length,
              fileName: optimized.fileName,
              contentType: optimized.contentType,
            });
            if (this.createForm !== form) {
              // formulário fechado durante o envio: a foto não pertence a nada
              window.WimariImages.deleteUnused([url], this.products);
              continue;
            }
            form.images.push(url);
            this.sessionUploads.push(url);
            this.photoJobs = this.photoJobs.filter((j) => j.id !== job.id);
          } catch (err) {
            job.status = 'error';
            job.message = err?.message || 'Falha ao enviar';
          }
        }
      } finally {
        this.photoQueueRunning = false;
      }
    },

    retryPhotoJob(job) {
      job.status = 'queued';
      job.message = '';
      this.runPhotoQueue();
    },

    dismissPhotoJob(job) {
      this.photoJobs = this.photoJobs.filter((j) => j.id !== job.id);
    },

    photoJobLabel(job) {
      if (job.status === 'processing') return 'Otimizando…';
      if (job.status === 'uploading') return 'Enviando…';
      if (job.status === 'error') return 'Falhou';
      return 'Na fila';
    },

    // —— Validação e gravação ——
    validateForm(forPublish) {
      const f = this.createForm;
      const errors = {};
      const ref = String(f.ref || '').trim().toLowerCase();
      if (ref && this.products.some((p) => p.id !== this.editingId && String(p.ref || '').trim().toLowerCase() === ref)) {
        errors.ref = 'Este SKU já está em uso por outro produto.';
      }
      const price = this.parseMoney(this.priceText);
      if (!this.priceOnRequest && Number.isNaN(price)) errors.price = 'Valor inválido. Ex.: 189,90';
      if (Number.isNaN(this.parseMoney(this.costText))) errors.cost = 'Valor inválido. Ex.: 72,50';
      if (forPublish) {
        if (!String(f.name || '').trim()) errors.name = 'Informe o nome do produto.';
        if (!(f.images || []).length) errors.photos = 'Adicione pelo menos 1 foto.';
        if (!String(f.shortDescription || '').trim()) errors.description = 'Escreva uma descrição curta.';
        if (!errors.price && !this.formPriceValid) {
          errors.price = this.allowPriceOnRequest
            ? 'Informe o preço ou marque “Preço sob consulta”.'
            : 'Informe o preço de venda.';
        }
      }
      this.formErrors = errors;
      const first = FORM_FIELD_ORDER.find((key) => errors[key]);
      if (first) {
        this.$nextTick(() => {
          const el = document.getElementById(`field-${first}`);
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el?.querySelector?.('input, textarea')?.focus?.({ preventScroll: true });
          if (el?.matches?.('input, textarea')) el.focus({ preventScroll: true });
        });
      }
      return !first;
    },

    buildCreateProduct(asDraft) {
      const store = window.CatalogStore;
      const f = store.clone(this.createForm);
      const product = store.normalizeProduct(f);
      product.name = (f.name || '').trim() || 'Produto sem nome';
      product.ref = (f.ref || '').trim() || store.suggestSku(product.category.slug, this.products);
      product.shortDescription = (f.shortDescription || '').trim();
      product.usage = (f.usage || '').trim();
      product.composition = (f.composition || '').trim();
      product.images = (f.images || []).filter(Boolean);
      product.actives = (f.actives || []).filter(Boolean);
      product.stock = Math.max(0, Math.floor(Number(f.stock) || 0));
      const alert = Number(f.stockAlert);
      product.stockAlert = Number.isFinite(alert) && alert >= 0 ? Math.floor(alert) : store.DEFAULT_STOCK_ALERT;
      const price = this.priceOnRequest ? null : this.parseMoney(this.priceText);
      product.price = price === null || Number.isNaN(price) ? null : price;
      const cost = this.parseMoney(this.costText);
      product.costPrice = cost === null || Number.isNaN(cost) ? null : cost;
      product.badge = String(f.badge || '').trim() || null;
      product.available = f.available !== false;
      product.draft = asDraft;

      const specs = [];
      const volume = (f.volume || '').trim();
      if (volume) specs.push({ label: 'Volume', value: volume });
      (f.extraSpecs || []).forEach((s) => {
        const label = (s.label || '').trim();
        const value = (s.value || '').trim();
        if (label && value) specs.push({ label, value });
      });
      // Campos desligados continuam guardados no produto, mas não vão para a vitrine.
      if (this.showUsage && product.usage) specs.push({ label: 'Uso', value: product.usage });
      if (this.showComposition && product.composition) specs.push({ label: 'Composição', value: product.composition });
      product.specs = specs;
      delete product.volume;
      delete product.extraSpecs;

      product.id = this.editingId || store.uniqueId(product.name || product.ref, this.products);
      return product;
    },

    /** Grava o produto do formulário; só atualiza a lista local se o Firebase aceitar. */
    async commitFormProduct(product) {
      clearTimeout(this.saveTimer); // leva junto as alterações rápidas pendentes da lista
      this.saveTimer = null;
      const next = [...this.products];
      if (this.editingId) {
        const idx = next.findIndex((p) => p.id === this.editingId);
        if (idx === -1) {
          this.showFeedback('Produto não encontrado.');
          return false;
        }
        next.splice(idx, 1, product);
      } else {
        next.unshift(product);
      }
      this.formBusy = true;
      try {
        await this.persist(next);
        this.products = next;
        this.saveState = 'idle';
        const dropped = [...this.originalImages, ...this.sessionUploads].filter((u) => !product.images.includes(u));
        window.WimariImages.deleteUnused(dropped, next);
        return true;
      } catch (err) {
        await this.handleSaveError(err);
        return false;
      } finally {
        this.formBusy = false;
      }
    },

    async saveCreateDraft() {
      if (!this.createForm || this.formBusy) return;
      if (!this.validateForm(false)) return;
      if (this.isEditingPublished) {
        const ok = await this.askConfirm({
          title: 'Tirar da vitrine?',
          message: 'O produto vira rascunho e some da vitrine até ser publicado de novo.',
          confirmLabel: 'Tirar da vitrine',
        });
        if (!ok) return;
      }
      const wasPublished = this.isEditingPublished;
      if (!(await this.commitFormProduct(this.buildCreateProduct(true)))) return;
      this.closeCreate();
      this.showFeedback(wasPublished ? 'Produto tirado da vitrine (rascunho)' : 'Rascunho salvo');
    },

    async publishCreate() {
      if (!this.createForm || this.formBusy) return;
      if (!this.validateForm(true)) {
        this.showFeedback('Revise os campos destacados', 2800);
        return;
      }
      const wasPublished = this.isEditingPublished;
      const product = this.buildCreateProduct(false);
      if (!(await this.commitFormProduct(product))) return;
      this.closeCreate();
      if (window.CatalogStore.isOutOfStock(product)) {
        this.showFeedback(`${wasPublished ? 'Alterações salvas' : 'Produto publicado'} — aparece como Esgotado (estoque 0)`, 3600);
      } else {
        this.showFeedback(wasPublished ? 'Alterações salvas' : 'Produto publicado');
      }
    },

    async deleteCurrentProduct() {
      if (!this.editingId || this.formBusy) return;
      const name = (this.createForm?.name || '').trim() || 'este produto';
      const ok = await this.askConfirm({
        title: 'Remover produto',
        message: `Remover “${name}” do catálogo e apagar as fotos? Esta ação não pode ser desfeita. Para só esconder, use “Tirar da vitrine”.`,
        confirmLabel: 'Remover',
        danger: true,
      });
      if (!ok) return;
      const removed = this.products.find((p) => p.id === this.editingId);
      const next = this.products.filter((p) => p.id !== this.editingId);
      this.formBusy = true;
      try {
        await this.persist(next);
        this.products = next;
        window.WimariImages.deleteUnused([...(removed?.images || []), ...this.sessionUploads], next);
        this.closeCreate();
        this.showFeedback('Produto removido');
      } catch (err) {
        await this.handleSaveError(err);
      } finally {
        this.formBusy = false;
      }
    },

    onImageError(event) {
      const img = event?.target;
      if (!img || img.dataset.fallbackApplied === '1') return;
      img.dataset.fallbackApplied = '1';
      img.removeAttribute('src');
      img.classList.add('img-fallback');
    },
  }));
});
