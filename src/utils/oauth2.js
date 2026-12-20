const fs = require('fs');
const http = require('http');
const https = require('https');
const { HttpProxyAgent } = require('http-proxy-agent');
const { HttpsProxyAgent } = require('https-proxy-agent');

/**
 * Resolves Bruno OAuth2 auth blocks.
 *
 * Bruno does not store access tokens in the collection, and newman cannot
 * request them (it only applies an existing accessToken). So before scanning we
 * fetch the token for the grants that need no browser interaction
 * (client_credentials, password) and write it into the Postman auth block.
 *
 * Grants that need a browser (authorization_code, implicit) cannot be resolved
 * here: pass the token with -A instead.
 */

const SUPPORTED_GRANTS = ['client_credentials', 'password'];

function warn(msg) {
    // stderr keeps --json stdout clean
    console.error(`[WARN] OAuth2: ${msg}`);
}

/** Variables from the environment (object or Postman env file path). */
function envToVars(env) {
    let obj = env;
    if (typeof env === 'string') {
        try { obj = JSON.parse(fs.readFileSync(env, 'utf8')); } catch (e) { return {}; }
    }
    const vars = {};
    ((obj && obj.values) || []).forEach(v => {
        if (v.enabled !== false) vars[v.key] = v.value;
    });
    return vars;
}

function substitute(value, vars) {
    if (typeof value !== 'string') return value;
    return value.replace(/\{\{\s*([^}\s]+)\s*\}\}/g, (m, name) => (name in vars ? vars[name] : m));
}

function postForm(url, headers, body, { proxy, insecure }) {
    return new Promise((resolve, reject) => {
        const u = new URL(url);
        const isHttps = u.protocol === 'https:';
        const options = {
            method: 'POST',
            headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
            rejectUnauthorized: !insecure
        };
        if (proxy) options.agent = isHttps ? new HttpsProxyAgent(proxy) : new HttpProxyAgent(proxy);

        const req = (isHttps ? https : http).request(u, options, res => {
            let data = '';
            res.on('data', c => { data += c; });
            res.on('end', () => resolve({ status: res.statusCode, body: data }));
        });
        req.setTimeout(30000, () => req.destroy(new Error('timeout')));
        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

async function fetchToken(cfg, opts) {
    const params = new URLSearchParams();
    params.set('grant_type', cfg.grantType);
    if (cfg.scope) params.set('scope', cfg.scope);
    if (cfg.grantType === 'password') {
        params.set('username', cfg.username || '');
        params.set('password', cfg.password || '');
    }

    const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
    if (cfg.credentialsPlacement === 'basic_auth_header') {
        headers.Authorization = 'Basic ' + Buffer.from(`${cfg.clientId || ''}:${cfg.clientSecret || ''}`).toString('base64');
    } else {
        if (cfg.clientId) params.set('client_id', cfg.clientId);
        if (cfg.clientSecret) params.set('client_secret', cfg.clientSecret);
    }

    const res = await postForm(cfg.accessTokenUrl, headers, params.toString(), opts);
    if (res.status < 200 || res.status >= 300) {
        throw new Error(`token endpoint returned HTTP ${res.status}`);
    }
    let json;
    try { json = JSON.parse(res.body); } catch (e) { throw new Error('token endpoint did not return JSON'); }

    const token = json[cfg.tokenSource === 'id_token' ? 'id_token' : 'access_token'];
    if (!token) throw new Error('token not found in response');
    return token;
}

/** Applies a token to the Postman auth block (or the URL for custom query keys). */
function applyToken(item, token) {
    const auth = item.request.auth;
    const cfg = auth._oauth2;
    delete auth._oauth2;

    const inUrl = cfg.tokenPlacement === 'url';
    const customKey = inUrl && cfg.tokenQueryKey && cfg.tokenQueryKey !== 'access_token';

    if (customKey) {
        // newman always names the query param access_token; honour Bruno's custom key
        const sep = String(item.request.url).includes('?') ? '&' : '?';
        item.request.url = `${item.request.url}${sep}${encodeURIComponent(cfg.tokenQueryKey)}=${encodeURIComponent(token)}`;
        item.request.auth = { type: 'noauth' };
        return;
    }

    auth.oauth2 = [
        { key: 'accessToken', value: token, type: 'string' },
        { key: 'addTokenTo', value: inUrl ? 'queryParams' : 'header', type: 'string' },
        { key: 'headerPrefix', value: cfg.tokenHeaderPrefix === undefined ? 'Bearer' : cfg.tokenHeaderPrefix, type: 'string' }
    ];
}

function collectItems(items, out = []) {
    for (const item of items || []) {
        if (item.request && item.request.auth && item.request.auth._oauth2) out.push(item);
        if (item.item) collectItems(item.item, out);
    }
    return out;
}

/**
 * Mutates the collection: every request with a pending OAuth2 block gets a token.
 * @param {Object} collection - Postman-format collection (from the Bruno loader)
 * @param {{environment: *, token: string, proxy: string, insecure: boolean}} opts
 */
async function resolveOAuth2(collection, opts = {}) {
    const items = collectItems(collection.item);
    if (!items.length) return;

    const vars = envToVars(opts.environment);
    const cache = new Map(); // same client/endpoint -> one token request
    const warned = new Set();

    for (const item of items) {
        const raw = item.request.auth._oauth2;

        // -A overrides everything (needed for grants we cannot run, or secret vars)
        if (opts.token) {
            applyToken(item, opts.token.replace(/^Bearer\s+/i, ''));
            continue;
        }

        const cfg = {};
        Object.keys(raw).forEach(k => { cfg[k] = substitute(raw[k], vars); });
        const label = `${cfg.grantType} @ ${cfg.accessTokenUrl}`;

        if (!SUPPORTED_GRANTS.includes(cfg.grantType)) {
            if (!warned.has(label)) {
                warned.add(label);
                warn(`grant "${cfg.grantType}" needs a browser and is not supported; provide the token with -A`);
            }
            delete item.request.auth._oauth2;
            item.request.auth = { type: 'noauth' };
            continue;
        }

        const key = JSON.stringify([cfg.grantType, cfg.accessTokenUrl, cfg.clientId, cfg.clientSecret, cfg.scope, cfg.username, cfg.password, cfg.credentialsPlacement, cfg.tokenSource]);
        if (!cache.has(key)) {
            cache.set(key, fetchToken(cfg, opts).catch(err => {
                warn(`could not get token (${label}): ${err.message}. Requests will be sent without it.`);
                return null;
            }));
        }

        const token = await cache.get(key);
        if (token) {
            applyToken(item, token);
        } else {
            delete item.request.auth._oauth2;
            item.request.auth = { type: 'noauth' };
        }
    }
}

module.exports = { resolveOAuth2 };
