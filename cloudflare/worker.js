/**
 * Fotos dos produtos Wimari no Cloudflare R2.
 *
 *   GET    /images/<chave>   público — serve a foto (cache longo na borda)
 *   PUT    /images/<chave>   admin   — grava a foto (corpo = imagem, até 3 MB)
 *   DELETE /images/<chave>   admin   — apaga a foto
 *
 * "Admin" = pedido com `Authorization: Bearer <ID token do Firebase>` de uma conta
 * com documento admins/{e-mail} no Firestore. Quem valida o token é o próprio Firestore:
 * o Worker lê admins/{e-mail} com o token da utilizadora e só aceita resposta 200
 * (as regras só deixam cada conta ler o próprio documento).
 *
 * Bindings (wrangler.toml): IMAGES (bucket R2), FIREBASE_PROJECT_ID, ALLOWED_ORIGINS.
 */
const MAX_BYTES = 3 * 1024 * 1024;
const KEY_PATTERN = /^[a-zA-Z0-9_-]{1,48}\/[a-zA-Z0-9._-]{1,96}\.(webp|jpg|jpeg|png)$/;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!url.pathname.startsWith('/images/')) return json({ error: 'Não encontrado' }, 404, cors);

    const key = decodeURIComponent(url.pathname.slice('/images/'.length));
    if (!KEY_PATTERN.test(key)) return json({ error: 'Chave inválida' }, 400, cors);

    if (request.method === 'GET' || request.method === 'HEAD') return serveImage(request, env, ctx, key);

    if (request.method === 'PUT' || request.method === 'DELETE') {
      const denied = await requireStoreAdmin(request, env);
      if (denied) return json({ error: denied.message }, denied.status, cors);

      if (request.method === 'DELETE') {
        await env.IMAGES.delete(key);
        return json({ ok: true }, 200, cors);
      }

      const type = request.headers.get('Content-Type') || '';
      if (!type.startsWith('image/')) return json({ error: 'Envie uma imagem' }, 415, cors);
      const body = await request.arrayBuffer();
      if (body.byteLength === 0 || body.byteLength > MAX_BYTES) {
        return json({ error: 'Imagem vazia ou maior que 3 MB' }, 413, cors);
      }
      await env.IMAGES.put(key, body, {
        httpMetadata: { contentType: type, cacheControl: 'public, max-age=31536000, immutable' },
      });
      return json({ url: `${url.origin}/images/${key}` }, 201, cors);
    }

    return json({ error: 'Método não permitido' }, 405, cors);
  },
};

async function serveImage(request, env, ctx, key) {
  const cache = caches.default;
  const cached = await cache.match(request);
  if (cached) return cached;

  const object = await env.IMAGES.get(key);
  if (!object) return new Response('Não encontrado', { status: 404 });

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('ETag', object.httpEtag);
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('Access-Control-Allow-Origin', '*');
  const response = new Response(request.method === 'HEAD' ? null : object.body, { headers });
  if (request.method === 'GET') ctx.waitUntil(cache.put(request, response.clone()));
  return response;
}

/** null = autorizado; senão { status, message }. */
async function requireStoreAdmin(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const claims = decodeJwtPayload(token);
  if (!claims || claims.aud !== env.FIREBASE_PROJECT_ID || claims.exp * 1000 < Date.now()) {
    return { status: 401, message: 'Faça login de novo' };
  }
  const email = String(claims.email || '').toLowerCase();
  if (!email || claims.email_verified !== true) {
    return { status: 403, message: 'Esta conta não tem acesso ao admin da loja' };
  }
  // Mesmo critério das regras do Firestore: documento admins/{e-mail}.
  const doc = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/admins/${encodeURIComponent(email)}`;
  const res = await fetch(doc, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 200) return null;
  if (res.status === 401) return { status: 401, message: 'Faça login de novo' };
  return { status: 403, message: 'Esta conta não tem acesso ao admin da loja' };
}

/** Só lê o conteúdo do JWT; a assinatura é validada pelo Firestore em requireStoreAdmin. */
function decodeJwtPayload(token) {
  try {
    const part = token.split('.')[1];
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    return JSON.parse(atob(base64));
  } catch {
    return null;
  }
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const ok = allowed.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return {
    'Access-Control-Allow-Origin': ok ? origin : allowed[0] || '',
    'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
  });
}
