/* Prem Misthan Bhandar — order push sender (Cloudflare Worker, free plan).
 *
 * Kaam: har 1 minute (Cron Trigger) Firebase Realtime Database check karta hai:
 *  1) Naya order aaye to pmb/adminTokens ke har admin phone ko push.
 *  2) Order ka status badle (confirmed / preparing / out / delivered /
 *     cancelled) to us customer ko push — token order ke saath
 *     (customerPushToken/customerPushKey) ya pmb/customerTokens se
 *     (phone number match karke, agar customer ne baad mein ON kiya ho).
 *  3) Admin ne promo bheja ho (pmb/promoQueue mein pending) to Notification
 *     ON wale SAB customers ko promo push. Promo khud se auto NAHI jata —
 *     sirf admin ke button dabane par queue mein aata hai.
 * App band ho tab bhi notification phone par aayega.
 *
 * SECRET (Cloudflare Worker Settings > Variables and Secrets mein daalna hai):
 *   FIREBASE_SERVICE_ACCOUNT_JSON  = Firebase service account JSON poora
 *   CRON_SECRET                    = apna banaya hua lamba random password
 *                                    (sirf manual test URL ke liye)
 * Service account JSON kabhi website/admin.html/GitHub par mat daalna.
 */

const DEFAULTS = {
  FIREBASE_PROJECT_ID: 'abod-prem-misthan',
  FIREBASE_DATABASE_URL: 'https://abod-prem-misthan-default-rtdb.asia-southeast1.firebasedatabase.app',
  ADMIN_URL: 'https://misthanprem.github.io/order/admin.html',
  CUSTOMER_URL: 'https://misthanprem.github.io/order/#orders',
  PROMO_URL: 'https://misthanprem.github.io/order/#home'
};

function cfg(env, key) { return env[key] || DEFAULTS[key]; }
function b64url(bytes) {
  let s = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlText(text) { return b64url(new TextEncoder().encode(text)); }
function pemToDer(pem) {
  const body = pem.replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '').replace(/\s+/g, '');
  const raw = atob(body);
  const der = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) der[i] = raw.charCodeAt(i);
  return der.buffer;
}

let cachedToken = null; // {value, exp} — isolate garam rahe to reuse
async function googleAccessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.exp > now + 60) return cachedToken.value;
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON secret missing');
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const header = b64urlText(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64urlText(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  }));
  const key = await crypto.subtle.importKey(
    'pkcs8', pemToDer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key,
    new TextEncoder().encode(header + '.' + claim));
  const jwt = header + '.' + claim + '.' + b64url(sig);
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') +
          '&assertion=' + encodeURIComponent(jwt)
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error('Google token nahi mila: ' + r.status);
  cachedToken = { value: d.access_token, exp: now + (d.expires_in || 3600) };
  return cachedToken.value;
}

async function db(env, accessToken, method, path, body) {
  const r = await fetch(cfg(env, 'FIREBASE_DATABASE_URL') + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + accessToken,
      'Content-Type': 'application/json'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
  if (!r.ok) throw new Error('Database ' + method + ' ' + path + ' fail: ' + r.status);
  return data;
}

async function sendPush(env, accessToken, token, msg) {
  const message = {
    token,
    data: {
      title: msg.title,
      body: msg.body,
      url: msg.url,
      orderKey: String(msg.orderKey || ''),
      tag: msg.tag || 'pmb-order',
      audience: msg.audience || 'admin',
      requireInteraction: msg.requireInteraction ? 'true' : 'false'
    },
    webpush: {
      headers: { Urgency: 'high', TTL: '3600' },
      fcm_options: { link: msg.url }
    }
  };
  const r = await fetch(
    'https://fcm.googleapis.com/v1/projects/' + cfg(env, 'FIREBASE_PROJECT_ID') + '/messages:send',
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ message })
    });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, error: d && d.error ? d.error.status || d.error.message : '' };
}

const CUSTOMER_STATUS_MSG = {
  confirmed: { title: '✅ Order confirm ho gaya!', line: 'Aapka order confirm ho gaya hai, jaldi taiyaar kar rahe hain 🙏' },
  preparing: { title: '👨‍🍳 Aapka order ban raha hai', line: 'Aapka order ab taiyaar ho raha hai' },
  out:       { title: '🛵 Order delivery par nikal gaya', line: 'Aapka order delivery ke liye nikal chuka hai, taiyaar rahein!' },
  delivered: { title: '✔ Order deliver ho gaya', line: 'Dhanyawaad! Aapka order deliver ho gaya hai 🙏' },
  cancelled: { title: '✖ Order cancel ho gaya', line: 'Aapka order cancel kar diya gaya hai. Sawaal ho to dukaan par call/WhatsApp karein' }
};

function resolveCustomerToken(order, customerTokensObj) {
  const recs = Object.entries(customerTokensObj || {})
    .filter(([, v]) => v && v.token && v.enabled !== false);
  // 1) Order ke saath link hua token key — sabse taza token wahi milega.
  if (order.customerPushKey) {
    const hit = recs.find(([k]) => k === order.customerPushKey);
    if (hit) return { key: hit[0], token: hit[1].token };
  }
  // 2) Order mein save token.
  if (order.customerPushToken) return { key: order.customerPushKey || null, token: order.customerPushToken };
  // 3) Customer ne order ke baad Notification ON kiya ho to phone match.
  const phone = String(order.phone || '').replace(/\D/g, '').slice(-10);
  if (phone) {
    const byPhone = recs
      .filter(([, v]) => String(v.phone || '').replace(/\D/g, '').slice(-10) === phone)
      .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
    if (byPhone.length) return { key: byPhone[0][0], token: byPhone[0][1].token };
  }
  return null;
}

function orderAgeMs(order) {
  const c = order && order.createdAt;
  const ts = typeof c === 'number' ? c : Date.parse(c || '');
  return Number.isFinite(ts) ? Date.now() - ts : 0;
}


async function processPromos(env, accessToken, customerTokensObj) {
  let queue = null;
  try {
    queue = await db(env, accessToken, 'GET', '/pmb/promoQueue.json?orderBy=%22%24key%22&limitToLast=20');
  } catch (_) { return { promoSent: 0, promos: 0 }; }
  const entries = Object.entries(queue || {});
  const tokenEntries = Object.entries(customerTokensObj || {})
    .filter(([, v]) => v && v.token && v.enabled !== false);
  let promoSent = 0, promos = 0;
  for (const [key, promo] of entries) {
    if (!promo || !promo.title || !promo.body) continue;
    const age = Date.now() - (+promo.createdAt || 0);
    const stuckSending = promo.status === 'sending' && Date.now() - (+promo.claimedAt || 0) > 10 * 60 * 1000;
    if (promo.status !== 'pending' && !stuckSending) continue;
    if (age > 60 * 60 * 1000) { // 1 ghante se purana promo ab mat bhejo
      await db(env, accessToken, 'PATCH', '/pmb/promoQueue/' + encodeURIComponent(key) + '.json',
        { status: 'expired' }).catch(() => null);
      continue;
    }
    if (!tokenEntries.length) {
      if (age > 10 * 60 * 1000) {
        await db(env, accessToken, 'PATCH', '/pmb/promoQueue/' + encodeURIComponent(key) + '.json',
          { status: 'no_customers', sentAt: Date.now(), sentCount: 0 }).catch(() => null);
      }
      continue; // 10 minute tak intezaar — koi customer ON kare to mil jaye
    }
    // Claim karo taaki do run ek saath double na bhej dein.
    await db(env, accessToken, 'PATCH', '/pmb/promoQueue/' + encodeURIComponent(key) + '.json',
      { status: 'sending', claimedAt: Date.now() }).catch(() => null);
    let ok = 0, failed = 0;
    for (const [tokenKey, rec] of tokenEntries) {
      const res = await sendPush(env, accessToken, rec.token, {
        title: String(promo.title).slice(0, 80),
        body: String(promo.body).slice(0, 180),
        url: cfg(env, 'PROMO_URL'), orderKey: '',
        tag: 'pmb-promo-' + key, audience: 'customer', requireInteraction: false
      });
      if (res.ok) { ok++; promoSent++; }
      else {
        failed++;
        if (res.status === 404 || res.error === 'UNREGISTERED' || res.error === 'INVALID_ARGUMENT') {
          await db(env, accessToken, 'DELETE', '/pmb/customerTokens/' + encodeURIComponent(tokenKey) + '.json')
            .catch(() => null);
        }
      }
    }
    promos++;
    await db(env, accessToken, 'PATCH', '/pmb/promoQueue/' + encodeURIComponent(key) + '.json',
      { status: 'sent', sentAt: Date.now(), sentCount: ok, failedCount: failed }).catch(() => null);
  }
  return { promoSent, promos };
}

async function checkOrders(env) {
  const accessToken = await googleAccessToken(env);
  const [orders, tokensObj, customerTokensObj, state] = await Promise.all([
    db(env, accessToken, 'GET', '/pmb/orders.json?orderBy=%22%24key%22&limitToLast=50'),
    db(env, accessToken, 'GET', '/pmb/adminTokens.json'),
    db(env, accessToken, 'GET', '/pmb/customerTokens.json'),
    db(env, accessToken, 'GET', '/pmb/pushState.json')
  ]);
  const orderEntries = Object.entries(orders || {});
  const tokenEntries = Object.entries(tokensObj || {})
    .filter(([, v]) => v && v.token && v.enabled !== false);
  const statusOf = (o) => String((o && o.status) || 'new').toLowerCase();

  // Pehli baar: purane orders par notification ki baarish na ho.
  if (!state || !state.initialized) {
    await db(env, accessToken, 'PUT', '/pmb/pushState.json', {
      initialized: true,
      notified: Object.fromEntries(orderEntries.map(([k]) => [k, true])),
      customerStatus: Object.fromEntries(orderEntries.map(([k, o]) => [k, statusOf(o)])),
      updatedAt: Date.now()
    });
    const pr = await processPromos(env, accessToken, customerTokensObj);
    return { firstRun: true, orders: orderEntries.length, tokens: tokenEntries.length, sent: 0, customerSent: 0, ...pr };
  }

  const notified = state.notified || {};
  // Purana state (customer notification se pehle ka): current status ko
  // "dekha hua" mark karo, is run mein customer ko kuch mat bhejo.
  let customerStatus = state.customerStatus;
  let customerInitRun = false;
  if (!customerStatus || typeof customerStatus !== 'object') {
    customerStatus = Object.fromEntries(orderEntries.map(([k, o]) => [k, statusOf(o)]));
    customerInitRun = true;
  }
  let stateDirty = customerInitRun;

  // --- 1) Admin: naye order ---
  const fresh = orderEntries.filter(([k, o]) =>
    o && !notified[k] && statusOf(o) === 'new');
  let sent = 0;

  for (const [orderKey, order] of fresh) {
    if (orderAgeMs(order) > 30 * 60 * 1000) { notified[orderKey] = true; stateDirty = true; continue; }
    if (!tokenEntries.length) continue;
    let anyOk = false;
    const name = order.customerName || order.name || 'Customer';
    const total = order.total != null ? ' • ₹' + order.total : '';
    for (const [tokenKey, rec] of tokenEntries) {
      const res = await sendPush(env, accessToken, rec.token, {
        title: '🔔 Naya Order! Prem Misthan Bhandar',
        body: name + ' ka order aaya hai' + total + ' — admin kholo',
        url: cfg(env, 'ADMIN_URL'), orderKey,
        tag: 'pmb-order-' + orderKey, audience: 'admin', requireInteraction: true
      });
      if (res.ok) { anyOk = true; sent++; }
      else if (res.status === 404 || res.error === 'UNREGISTERED' || res.error === 'INVALID_ARGUMENT') {
        await db(env, accessToken, 'DELETE', '/pmb/adminTokens/' + encodeURIComponent(tokenKey) + '.json')
          .catch(() => null);
      }
    }
    if (anyOk) { notified[orderKey] = true; stateDirty = true; }
  }

  // --- 2) Customer: status badla to push ---
  let customerSent = 0;
  if (!customerInitRun) {
    for (const [orderKey, order] of orderEntries) {
      if (!order) continue;
      const st = statusOf(order);
      if (customerStatus[orderKey] === st) continue;
      if (!CUSTOMER_STATUS_MSG[st]) { // new / pending_payment — sirf yaad rakho
        customerStatus[orderKey] = st; stateDirty = true; continue;
      }
      // Bahut purana order (30 din+) — ab push ka fayda nahi.
      if (orderAgeMs(order) > 30 * 24 * 60 * 60 * 1000) {
        customerStatus[orderKey] = st; stateDirty = true; continue;
      }
      const target = resolveCustomerToken(order, customerTokensObj);
      if (!target) continue; // token nahi hai — customer ON kare to agle minute try hoga (7 din tak)
      if (orderAgeMs(order) > 7 * 24 * 60 * 60 * 1000 && !order.customerPushToken) {
        customerStatus[orderKey] = st; stateDirty = true; continue;
      }
      const m = CUSTOMER_STATUS_MSG[st];
      const oid = order.id ? 'Order ' + order.id + ' • ' : '';
      const total = order.total != null ? '₹' + order.total + ' • ' : '';
      const res = await sendPush(env, accessToken, target.token, {
        title: m.title,
        body: oid + total + m.line,
        url: cfg(env, 'CUSTOMER_URL'), orderKey,
        tag: 'pmb-status-' + orderKey, audience: 'customer', requireInteraction: false
      });
      if (res.ok) {
        customerSent++;
        customerStatus[orderKey] = st; stateDirty = true;
      } else if (res.status === 404 || res.error === 'UNREGISTERED' || res.error === 'INVALID_ARGUMENT') {
        if (target.key) {
          await db(env, accessToken, 'DELETE', '/pmb/customerTokens/' + encodeURIComponent(target.key) + '.json')
            .catch(() => null);
        }
        customerStatus[orderKey] = st; stateDirty = true; // band token par baar-baar try nahi
      }
      // Baaki error (server/network) par mark nahi — agle minute dobara try.
    }
  }

  if (stateDirty) {
    const prune = (obj) => Object.fromEntries(Object.entries(obj).slice(-200));
    await db(env, accessToken, 'PUT', '/pmb/pushState.json', {
      initialized: true,
      notified: prune(notified),
      customerStatus: prune(customerStatus),
      updatedAt: Date.now()
    });
  }
  const pr = await processPromos(env, accessToken, customerTokensObj);
  return { orders: orderEntries.length, fresh: fresh.length, tokens: tokenEntries.length, sent, customerSent, ...pr };
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(checkOrders(env).catch((e) => console.error(String(e && e.message || e))));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return new Response('OK — Prem Misthan push worker chal raha hai');
    if (url.pathname === '/check') {
      if (!env.CRON_SECRET || request.headers.get('x-cron-secret') !== env.CRON_SECRET) {
        return new Response('Secret galat hai', { status: 403 });
      }
      try {
        const result = await checkOrders(env);
        return Response.json(result);
      } catch (e) {
        return Response.json({ error: String(e && e.message || e) }, { status: 500 });
      }
    }
    return new Response('Prem Misthan push worker. /health dekho.', { status: 404 });
  }
};
