# Fotos dos produtos — Cloudflare R2 + Worker

As fotos ficam num bucket **R2** e passam por um **Worker** ([`worker.js`](worker.js)):

| Pedido | Quem | O quê |
| --- | --- | --- |
| `GET /images/<produto>/<arquivo>` | público | serve a foto (cache de 1 ano na borda) |
| `PUT /images/<produto>/<arquivo>` | admin da loja | grava a foto (até 3 MB, só imagem) |
| `DELETE /images/<produto>/<arquivo>` | admin da loja | apaga a foto |

"Admin da loja" = pedido com o token de login do Firebase de uma conta com
documento `admins/{e-mail}` no Firestore (o mesmo critério das regras — ver
[`firebase/SETUP.md`](../firebase/SETUP.md)).

Plano gratuito: R2 tem 10 GB grátis e sem custo de download; Workers grátis
até 100 mil pedidos/dia. O R2 pode pedir um meio de pagamento para ativar.

## Setup (uma vez)

1. Painel Cloudflare → **R2** → ativar (aceitar o plano gratuito).
2. No terminal, nesta pasta:

```bash
cd cloudflare
npx wrangler login
npx wrangler r2 bucket create wimari-images
npx wrangler deploy
```

3. O deploy mostra o endereço, ex.: `https://wimari-images.<sua-conta>.workers.dev`.
   Cole-o em [`js/config.js`](../js/config.js) → `imagesBaseUrl`, faça commit e push.

## Configuração

[`wrangler.toml`](wrangler.toml):

- `FIREBASE_PROJECT_ID` — projeto Firebase da Wimari (`wimari-a976d`).
- `ALLOWED_ORIGINS` — sites que podem enviar/apagar fotos (separados por vírgula).
  `localhost` é sempre aceite para testes.

Depois de mudar algo aqui: `npx wrangler deploy`.
