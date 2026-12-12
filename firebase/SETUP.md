# Firebase Wimari — setup

A Wimari usa um **projeto Firebase só dela**. Não reutilize o projeto de outro app:
um projeto tem um único conjunto de regras, e cada deploy substitui todas.

## 1. Criar o projeto (Console, uma vez)

Projeto da loja: **`wimari-a976d`**. Tudo no plano gratuito (Spark): as fotos
ficam no Cloudflare R2, não no Firebase Storage — ver [`cloudflare/README.md`](../cloudflare/README.md).

1. [console.firebase.google.com](https://console.firebase.google.com) → **Adicionar projeto** → nome `Wimari`.
2. **Firestore Database** → Criar banco de dados → modo produção → região `southamerica-east1` (São Paulo).
3. **Authentication** → Começar → **E-mail/senha** → ativar (só a primeira opção; *link por e-mail* fica desligado).
   Desative o **Google** se estiver ativo: o admin entra só com e-mail e senha.
   - **Configurações → Política de senha**: mínimo **8** caracteres, modo *Exigir*.
   - **Configurações → Proteção contra enumeração de e-mails**: ligada (projetos novos já vêm assim).
   - **Modelos** (Templates): idioma **Português (Brasil)**, nome do remetente **Wimari**.
     Os links de *redefinição de senha* e *confirmação de e-mail* usam a página pronta do Firebase.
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

## 3. Conta da loja (convite)

A senha é **só da cliente**: quem configura nunca a conhece. O acesso funciona por **convite**:

1. **Firestore → Iniciar coleção** `admins` (nas próximas: **Adicionar documento**).
   **ID do documento** = o e-mail da loja em minúsculas (um e-mail que a cliente controla),
   ex.: `loja.wimari@gmail.com`. Pode ficar sem campos. Esse documento é o convite.
2. A cliente abre `/admin/` → **Criar conta** (é a tela que aparece no primeiro acesso)
   → digita esse e-mail e cria a própria senha.
3. O admin envia sozinho o **link de confirmação** do e-mail; ela clica e toca em **Já confirmei**.
   (As regras e o Worker das fotos exigem e-mail confirmado.)
4. Só então o admin confere o convite: e-mail sem documento em `admins/` não entra, mesmo com conta criada.

Depois disso ela troca a senha em **Perfil → Alterar senha** e, se esquecer, usa **Esqueci minha senha**.

Só contas com documento em `admins/` entram no admin, gravam o catálogo e enviam fotos. Para tirar
o acesso de alguém, apague o documento com o e-mail dela (e, se quiser, desative o usuário em Authentication).
Se a cliente perder o acesso ao próprio e-mail, só o dono do projeto resolve: em Authentication,
troque o e-mail do usuário (e o documento em `admins/`).

## Modo de teste da interface (sem login)

Só em `localhost`: abra `/admin/?teste` (ou o botão **Modo de teste** na tela de login). Entra sem
conta, com os produtos de exemplo de `dev/catalogo-teste.json`, e **nada é gravado** — catálogo,
fotos e senha ficam simulados. Em produção o modo não existe (e `dev/` está no `.vercelignore`).

## Primeiro uso

`/admin/` → login → se `catalog/main` estiver vazio, o seed `data/products.json` é enviado.

## Onde ficam os dados

- `catalog/main` — catálogo **público** (a vitrine lê sem login). Nunca guardar aqui dados internos.
- `catalog_private/main` — dados **só da loja** (`costs`: preço de custo por id de produto).
  O admin grava os dois na mesma transação.
- `admins/{e-mail}` — contas com acesso ao admin (só pelo Console).
- Fotos: Cloudflare R2 via Worker (leitura pública, envio só admin) — [`cloudflare/README.md`](../cloudflare/README.md).

## Ordem dos scripts na página

`config.js` → `firebase-config.js` → `firebase.js`
