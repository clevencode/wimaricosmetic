# Firebase Wimari — setup

A Wimari usa um **projeto Firebase só dela**. Não reutilize o projeto de outro app:
um projeto tem um único conjunto de regras, e cada deploy substitui todas.

## 1. Criar o projeto (Console, uma vez)

Projeto da loja: **`wimari-a976d`**. Tudo no plano gratuito (Spark): as fotos
ficam no Cloudflare R2, não no Firebase Storage — ver [`cloudflare/README.md`](../cloudflare/README.md).

1. [console.firebase.google.com](https://console.firebase.google.com) → **Adicionar projeto** → nome `Wimari`.
2. **Firestore Database** → Criar banco de dados → modo produção → região `southamerica-east1` (São Paulo).
3. **Authentication** → Começar → **Google** → ativar (e-mail de suporte = o seu).
   **E-mail/senha** fica desligado: o admin entra só com Google, sem senha.
4. **Authentication → Configurações → Domínios autorizados** → `localhost` e `wimaricosmetic.vercel.app`.

## 2. Ligar o site ao projeto

```bash
npx --yes firebase-tools login
node scripts/setup-firebase.mjs --project=ID_DO_PROJETO
```

O script cria a Web app `wimari`, escreve `js/firebase-config.js` e `.firebaserc`
e publica [`firestore.rules`](firestore.rules).

Faça commit de `js/firebase-config.js` e `.firebaserc` (são valores públicos; a
segurança está nas regras).

## 3. Conta da loja

Liberar uma conta Google = **um documento com o e-mail dela**:

1. **Firestore → Iniciar coleção** `admins` (nas próximas: **Adicionar documento**).
2. **ID do documento** = o e-mail Google em minúsculas, ex.: `loja.wimari@gmail.com`.
   Pode deixar sem campos (ou um campo `nome`).
3. Abra `/admin/` → **Entrar com Google** com essa conta.

Só contas com documento em `admins/` entram no admin, gravam o catálogo e enviam fotos. Estar
logado não basta: qualquer pessoa com conta Google consegue entrar no Firebase Auth. Para tirar
o acesso de alguém, apague o documento com o e-mail dela.

## Primeiro uso

`/admin/` → login → se `catalog/main` estiver vazio, o seed `data/products.json` é enviado.

## Onde ficam os dados

- `catalog/main` — catálogo **público** (a vitrine lê sem login). Nunca guardar aqui dados internos.
- `catalog_private/main` — dados **só da loja** (`costs`: preço de custo por id de produto).
  O admin grava os dois na mesma transação.
- `admins/{e-mail}` — contas Google com acesso ao admin (só pelo Console).
- Fotos: Cloudflare R2 via Worker (leitura pública, envio só admin) — [`cloudflare/README.md`](../cloudflare/README.md).

## Ordem dos scripts na página

`config.js` → `firebase-config.js` → `firebase.js`
