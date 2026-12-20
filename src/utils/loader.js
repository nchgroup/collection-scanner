const fs = require('fs');
const path = require('path');
const { bruToJsonV2, collectionBruToJson, bruToEnvJsonV2 } = require('@usebruno/lang');

/**
 * Loads Postman and Bruno collections/environments.
 * The format is auto-detected; Bruno input is converted in memory to a
 * Postman v2.1 collection so the scanners keep working unchanged.
 *
 * Supported Bruno inputs:
 *   - Collection directory (bruno.json + .bru files)
 *   - Bruno JSON export (single file)
 */

const POSTMAN_SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';

// ---------------------------------------------------------------- detection

function isDirectory(p) {
    try { return fs.statSync(p).isDirectory(); } catch (e) { return false; }
}

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * @returns {'postman'|'bruno-dir'|'bruno-json'|'bruno-bru'}
 */
function detectCollectionFormat(p) {
    if (isDirectory(p)) {
        if (fs.existsSync(path.join(p, 'bruno.json')) || fs.readdirSync(p).some(f => f.endsWith('.bru'))) {
            return 'bruno-dir';
        }
        throw new Error(`Directory is not a Bruno collection (no bruno.json or .bru files): ${p}`);
    }
    if (!fs.existsSync(p)) throw new Error(`Collection not found: ${p}`);
    if (p.endsWith('.bru')) return 'bruno-bru';

    const data = readJson(p);
    if (data.info && (data.item || data.info.schema)) return 'postman';
    if (Array.isArray(data.items) && !data.item) return 'bruno-json';
    return 'postman'; // fall back to previous behaviour
}

// ------------------------------------------------------------- .bru parsing

/**
 * Parses a .bru request with @usebruno/lang and normalises it to the same
 * shape as a Bruno JSON export request. Returns null for non-HTTP files.
 */
function parseBruRequest(text, fallbackName) {
    const j = bruToJsonV2(text);
    if (!j.http || !j.http.method) return null;

    const body = j.body || {};
    return {
        seq: parseInt(j.meta && j.meta.seq, 10) || 0,
        name: (j.meta && j.meta.name) || fallbackName,
        request: {
            method: j.http.method,
            url: j.http.url || '',
            headers: j.headers || [],
            params: j.params || [],
            body: {
                mode: j.http.body,
                json: body.json, text: body.text, xml: body.xml, graphql: body.graphql,
                formUrlEncoded: body.formUrlEncoded, multipartForm: body.multipartForm
            },
            auth: { mode: j.http.auth, ...(j.auth || {}) }
        }
    };
}

function ensureHeader(headers, key, value) {
    if (!headers.some(h => h.key.toLowerCase() === key.toLowerCase())) {
        headers.push({ key, value });
    }
}

function buildAuth(mode, src) {
    if (mode === 'bearer' && src.bearer) {
        return { type: 'bearer', bearer: [{ key: 'token', value: src.bearer.token || '', type: 'string' }] };
    }
    if (mode === 'basic' && src.basic) {
        return {
            type: 'basic',
            basic: [
                { key: 'username', value: src.basic.username || '', type: 'string' },
                { key: 'password', value: src.basic.password || '', type: 'string' }
            ]
        };
    }
    if (mode === 'apikey' && src.apikey) {
        return {
            type: 'apikey',
            apikey: [
                { key: 'key', value: src.apikey.key || '', type: 'string' },
                { key: 'value', value: src.apikey.value || '', type: 'string' },
                { key: 'in', value: src.apikey.placement === 'queryparams' ? 'query' : 'header', type: 'string' }
            ]
        };
    }
    if (mode === 'oauth2' && src.oauth2) {
        // Token is fetched later (utils/oauth2.js); _oauth2 carries the Bruno settings
        return {
            type: 'oauth2',
            oauth2: [{ key: 'accessToken', value: '', type: 'string' }],
            _oauth2: src.oauth2
        };
    }
    if (mode === 'none') return { type: 'noauth' };
    return null; // inherit / unsupported
}

// ------------------------------------------------------- Bruno directory

function sortBySeq(a, b) {
    return (a.seq - b.seq) || a.name.localeCompare(b.name);
}

function readCollectionLevel(file) {
    if (!fs.existsSync(file)) return {};
    try { return collectionBruToJson(fs.readFileSync(file, 'utf8')); } catch (e) { return {}; }
}

/**
 * Merges headers (parent first, child overrides by name, case-insensitive).
 */
function mergeHeaders(parent = [], child = []) {
    const out = parent.filter(p => !child.some(c => c.name.toLowerCase() === p.name.toLowerCase()));
    return out.concat(child);
}

/**
 * @param {string} dir
 * @param {{headers: Array, auth: Object|undefined}} inherited - collection/folder level settings
 */
function readBruDir(dir, inherited) {
    const items = [];

    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (['node_modules', 'environments', '.git'].includes(entry.name)) continue;

            const folder = readCollectionLevel(path.join(full, 'folder.bru'));
            const next = {
                headers: mergeHeaders(inherited.headers, folder.headers),
                auth: (folder.auth && folder.auth.mode && folder.auth.mode !== 'inherit') ? folder.auth : inherited.auth
            };
            const children = readBruDir(full, next);
            if (!children.length) continue;

            items.push({
                seq: parseInt(folder.meta && folder.meta.seq, 10) || 0,
                name: (folder.meta && folder.meta.name) || entry.name,
                item: children
            });
        } else if (entry.name.endsWith('.bru') && !['folder.bru', 'collection.bru'].includes(entry.name)) {
            const parsed = parseBruRequest(fs.readFileSync(full, 'utf8'), entry.name.replace(/\.bru$/, ''));
            if (!parsed) continue;

            parsed.request.headers = mergeHeaders(inherited.headers, parsed.request.headers);
            if (parsed.request.auth.mode === 'inherit' && inherited.auth) {
                parsed.request.auth = inherited.auth;
            }
            items.push({ seq: parsed.seq, name: parsed.name, _req: parsed.request });
        }
    }

    items.sort(sortBySeq);
    return items.map(({ seq, _req, ...rest }) => (_req ? convertBrunoJsonItem({ name: rest.name, request: _req }) : rest));
}

function loadBrunoDir(dir) {
    let name = path.basename(path.resolve(dir));
    const configFile = path.join(dir, 'bruno.json');
    if (fs.existsSync(configFile)) {
        try { name = readJson(configFile).name || name; } catch (e) { /* keep dir name */ }
    }

    const coll = readCollectionLevel(path.join(dir, 'collection.bru'));
    const inherited = {
        headers: coll.headers || [],
        auth: (coll.auth && coll.auth.mode && coll.auth.mode !== 'inherit') ? coll.auth : undefined
    };

    return { info: { name, schema: POSTMAN_SCHEMA }, item: readBruDir(dir, inherited) };
}

// ------------------------------------------------------- Bruno JSON export

function enabledKV(list = []) {
    return list.map(e => ({ key: e.name, value: e.value, disabled: e.enabled === false ? true : undefined }));
}

function convertBrunoJsonItem(item) {
    if (item.type === 'folder' || Array.isArray(item.items)) {
        return { name: item.name, item: (item.items || []).map(convertBrunoJsonItem).filter(Boolean) };
    }
    const r = item.request;
    if (!r) return null;

    const out = {
        name: item.name,
        request: { method: (r.method || 'GET').toUpperCase(), header: enabledKV(r.headers), url: r.url || '' }
    };

    (r.params || []).filter(p => p.type === 'path' && p.enabled !== false).forEach(p => {
        out.request.url = out.request.url.replace(new RegExp(`/:${p.name}(?=/|\\?|$)`), `/${p.value}`);
    });

    const body = r.body || {};
    switch (body.mode) {
        case 'json':
            out.request.body = { mode: 'raw', raw: body.json || '', options: { raw: { language: 'json' } } };
            ensureHeader(out.request.header, 'Content-Type', 'application/json');
            break;
        case 'text':
            out.request.body = { mode: 'raw', raw: body.text || '' };
            break;
        case 'xml':
            out.request.body = { mode: 'raw', raw: body.xml || '', options: { raw: { language: 'xml' } } };
            ensureHeader(out.request.header, 'Content-Type', 'application/xml');
            break;
        case 'graphql':
            out.request.body = { mode: 'graphql', graphql: { query: (body.graphql || {}).query || '', variables: (body.graphql || {}).variables || '' } };
            break;
        case 'formUrlEncoded':
            out.request.body = { mode: 'urlencoded', urlencoded: enabledKV(body.formUrlEncoded) };
            break;
        case 'multipartForm':
            out.request.body = { mode: 'formdata', formdata: enabledKV(body.multipartForm).map(e => ({ ...e, type: 'text' })) };
            break;
    }

    const a = r.auth || {};
    const auth = buildAuth(a.mode, { bearer: a.bearer, basic: a.basic, apikey: a.apikey, oauth2: a.oauth2 });
    if (auth) out.request.auth = auth;

    return out;
}

function loadBrunoJson(file) {
    const data = readJson(file);
    return {
        info: { name: data.name || path.basename(file), schema: POSTMAN_SCHEMA },
        item: (data.items || []).map(convertBrunoJsonItem).filter(Boolean)
    };
}

// ------------------------------------------------------------ public: collection

function loadCollection(collectionPath) {
    const resolved = path.resolve(collectionPath);
    const format = detectCollectionFormat(resolved);

    switch (format) {
        case 'bruno-dir': return { format: 'bruno', collection: loadBrunoDir(resolved) };
        case 'bruno-json': return { format: 'bruno', collection: loadBrunoJson(resolved) };
        case 'bruno-bru': {
            const item = parseBruRequest(fs.readFileSync(resolved, 'utf8'), path.basename(resolved, '.bru'));
            if (!item) throw new Error(`Not an HTTP request .bru file: ${resolved}`);
            return { format: 'bruno', collection: { info: { name: item.name, schema: POSTMAN_SCHEMA }, item: [convertBrunoJsonItem(item)] } };
        }
        default: return { format: 'postman', collection: readJson(resolved) };
    }
}

// ----------------------------------------------------------- public: environment

function toPostmanEnv(name, vars) {
    return {
        name,
        values: vars.map(v => ({ key: v.key, value: v.value, enabled: !v.disabled, type: v.secret ? 'secret' : 'default' })),
        _postman_variable_scope: 'environment'
    };
}

function parseBruEnvFile(file) {
    const j = bruToEnvJsonV2(fs.readFileSync(file, 'utf8'));
    return parseBrunoJsonEnv({ name: path.basename(file, '.bru'), variables: j.variables });
}

function parseBrunoJsonEnv(env) {
    return toPostmanEnv(env.name, (env.variables || []).map(v => ({
        key: v.name, value: v.value, disabled: v.enabled === false, secret: v.secret
    })));
}

/**
 * Resolves the environment to something newman accepts (a path or an object).
 * @param {string} envArg - value of -e (file path)
 */
function resolveEnvironment(envArg) {
    if (!envArg) return undefined;

    if (!fs.existsSync(envArg)) throw new Error(`Environment not found: ${envArg}`);
    if (envArg.endsWith('.bru')) return parseBruEnvFile(envArg);

    // Bruno JSON export: { name, variables: [...] } or whole-collection export with environments[]
    try {
        const data = readJson(envArg);
        if (Array.isArray(data.variables) && !data.values) return parseBrunoJsonEnv(data);
        if (Array.isArray(data.environments) && data.environments.length && !data.values) {
            return parseBrunoJsonEnv(data.environments[0]);
        }
    } catch (e) { /* not JSON, let newman report it */ }

    return envArg; // Postman environment: keep passing the path
}

module.exports = { loadCollection, resolveEnvironment };
