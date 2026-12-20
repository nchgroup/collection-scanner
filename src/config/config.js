/**
 * Configuración centralizada de la aplicación
 */
const { loadCollection, resolveEnvironment } = require('../utils/loader');
const { resolveOAuth2 } = require('../utils/oauth2');

class Config {
    constructor() {
        this.collectionFile = "";
        this.environmentPath = "";
        this.token = "";
        this.proxyURL = "";
        this.scanType = "";
        this.insecureReq = false;
        this.verbose = false;
        this.responseLimit = null;
        this.threads = 1;
        this.repeat = 1;
        this.jsonOutput = false;
        this.reporter = null;
        this._loaded = null;
        this._environment = undefined;
    }

    /**
     * Actualiza la configuración con los valores proporcionados
     * @param {Object} options - Opciones de configuración
     */
    update(options) {
        Object.keys(options).forEach(key => {
            if (this.hasOwnProperty(key)) {
                this[key] = options[key];
            }
        });
    }

    /**
     * Valida la configuración actual
     * @returns {Object} - Resultado de la validación
     */
    validate() {
        const errors = [];

        if (!this.collectionFile) {
            errors.push('Collection file is required');
        }

        if (!this.scanType) {
            errors.push('Scan type is required');
        }

        const validScanTypes = ['run', 'extract-urls', 'no-auth', 'cors', 'ratelimit'];
        if (this.scanType && !validScanTypes.includes(this.scanType)) {
            errors.push(`Invalid scan type. Valid types: ${validScanTypes.join(', ')}`);
        }

        if (this.threads < 1) {
            errors.push('Threads must be at least 1');
        }

        if (this.repeat < 1) {
            errors.push('Repeat must be at least 1');
        }

        return {
            isValid: errors.length === 0,
            errors
        };
    }

    /**
     * Obtiene la configuración de Newman
     * @returns {Object} - Configuración para Newman
     */
    /**
     * Loads the collection (Postman or Bruno, auto-detected). Cached.
     * @returns {Object} - Postman-format collection
     */
    loadCollection() {
        if (!this._loaded) {
            this._loaded = loadCollection(this.collectionFile);
        }
        return this._loaded.collection;
    }

    /**
     * Async setup before scanning: fetches OAuth2 tokens for Bruno collections.
     */
    async prepare() {
        const collection = this.loadCollection();
        if (this._loaded.format === 'bruno') {
            await resolveOAuth2(collection, {
                environment: this.getEnvironment(),
                token: this.token,
                proxy: this.proxyURL,
                insecure: this.insecureReq
            });
        }
    }

    /**
     * Detected collection format ('postman' | 'bruno')
     */
    get collectionFormat() {
        this.loadCollection();
        return this._loaded.format;
    }

    /**
     * Environment in a form newman accepts (path or object). Cached.
     */
    getEnvironment() {
        if (this._environment === undefined) {
            this._environment = resolveEnvironment(this.environmentPath) || null;
        }
        return this._environment || undefined;
    }

    getNewmanConfig() {
        const config = {
            collection: this.loadCollection(),
            insecure: this.insecureReq,
            verbose: this.verbose
        };

        const environment = this.getEnvironment();
        if (environment) {
            config.environment = environment;
        }

        return config;
    }

    /**
     * Muestra la configuración actual (para debug)
     */
    display() {
        const colors = require('colors/safe');
        console.log(colors.cyan("[DEBUG] Configuración:"));
        console.log(colors.cyan(`  - Collection: ${this.collectionFile} (${this.collectionFormat})`));
        console.log(colors.cyan(`  - Environment: ${this.environmentPath}`));
        console.log(colors.cyan(`  - Proxy: ${this.proxyURL || 'No configurado'}`));
        console.log(colors.cyan(`  - Scan Type: ${this.scanType}`));
        console.log(colors.cyan(`  - Threads: ${this.threads}`));
        console.log(colors.cyan(`  - Repeat: ${this.repeat}`));
        console.log(colors.cyan(`  - Insecure: ${this.insecureReq}`));
        console.log(colors.cyan(`  - Response Limit: ${this.responseLimit !== null ? (this.responseLimit === 0 ? 'Sin límite' : this.responseLimit + ' caracteres') : 'Deshabilitado'}`));
        console.log("");
    }
}

module.exports = Config;