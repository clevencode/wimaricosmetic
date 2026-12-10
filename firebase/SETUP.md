# Firebase Wimari — setup

A Wimari usa um **projeto Firebase só dela**. Não reutilize o projeto de outro app:
um projeto tem um único conjunto de regras, e cada deploy substitui todas.

## 1. Criar o projeto (Console, uma vez)

1. [console.firebase.google.com](https://console.firebase.google.com) → **Adicionar projeto** → nome `Wimari` (anote o ID, ex.: `wimari-cosmeticos`).
2. **Firestore Database** → Criar banco de dados → modo produção → região `southamerica-east1` (São Paulo).
3. **Storage** → Começar. Projetos novos exigem o plano **Blaze** para o Storage
   (tem cota gratuita; um catálogo pequeno costuma ficar em R$ 0, mas exige cartão).
4. **Authentication** → Começar → **E-mail/senha** → ativar.
5. **Authentication → Configurações → Domínios autorizados** → `localhost` e `wimaricosmetic.vercel.app`.

## 2. Ligar o site ao projeto

```bash
npx --yes firebase-tools login
node scripts/setup-firebase.mjs --project=ID_DO_PROJETO
```

O script cria a Web app `wimari`, escreve `js/firebase-config.js` e `.firebaserc`
e publica [`firestore.rules`](firestore.rules) + [`storage.rules`](storage.rules).
No primeiro deploy das regras do Storage, a CLI pode pedir para autorizar o acesso
do Storage ao Firestore (as regras consultam `admins/{uid}`): responda **sim**.

Faça commit de `js/firebase-config.js` e `.firebaserc` (são valores públicos; a
segurança está nas regras).

## 3. Conta da loja

1. **Authentication → Usuários → Adicionar usuário** → e-mail e senha da cliente.
2. Copie o **UID do usuário** dessa linha.
3. **Firestore → Iniciar coleção** `admins` → **ID do documento = o UID** → campo `email` (texto) com o e-mail.

Só contas com documento em `admins/` entram no admin e gravam o catálogo. Estar
logado não basta: com E-mail/senha ativo, qualquer pessoa consegue criar uma conta
pela API pública. Para tirar o acesso de alguém, apague o documento dela em `admins/`.

## Primeiro uso

`/admin/` → login → se `catalog/main` estiver vazio, o seed `data/products.json` é enviado.

## Onde ficam os dados

- `catalog/main` — catálogo **público** (a vitrine lê sem login). Nunca guardar aqui dados internos.
- `catalog_private/main` — dados **só da loja** (`costs`: preço de custo por id de produto).
  O admin grava os dois na mesma transação.
- `admins/{uid}` — contas com acesso ao admin (só pelo Console).
- Storage `product-images/` — fotos dos produtos (leitura pública, escrita só admin).

## Ordem dos scripts na página

`config.js` → `firebase-config.js` → `firebase.js`
