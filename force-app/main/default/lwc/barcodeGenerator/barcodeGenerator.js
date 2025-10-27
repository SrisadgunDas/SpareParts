import { LightningElement, track } from 'lwc';
import { loadScript } from 'lightning/platformResourceLoader';
import Html5QrcodeLib from '@salesforce/resourceUrl/Html5Qrcode';
import getProductById from '@salesforce/apex/QRScannerController.getProductById';
export default class barcodeGenerator extends LightningElement {
    @track product;
    @track error;
    @track isMobile = false;
    @track isInApp = false;
    @track fallbackUrl; // visible fallback when clipboard fails

    html5QrCode;
    initialized = false;

    renderedCallback() {
        if (this.initialized) return;
        this.initialized = true;

        // basic mobile detection (Salesforce mobile / phone browsers)
        this.isMobile = /Salesforce|Salesforce1|Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
        // specifically detect Salesforce in-app webview
        this.isInApp = /Salesforce|Salesforce1/.test(navigator.userAgent);

        loadScript(this, Html5QrcodeLib)
            .then(() => this.initScanner())
            .catch(err => {
                this.error = 'Error loading QR library: ' + ((err && err.message) ? err.message : JSON.stringify(err));
                console.error(err);
            });
    }

    // Copy current page URL to clipboard and show short instruction to open in browser
    async copyUrlAndExplain() {
        const url = window.location.href;
        try {
            await navigator.clipboard.writeText(url);
            this.error = 'Page URL copied to clipboard. Open this record in your mobile browser (menu → Open in Browser) and scan from there.';
            this.fallbackUrl = null;
        } catch (e) {
            // Do NOT call window.open here — the Salesforce native bridge can reference cordova and throw.
            // Instead expose the URL in the UI so the user can long-press / copy it manually.
            this.fallbackUrl = url;
            this.error = 'Unable to copy automatically. Tap and hold the URL below to copy it, or use the app menu → Open in Browser.';
            console.warn('Clipboard copy failed; showing fallback URL', e);
        }
    }

    // Manual copy helper for visible fallback (attempt clipboard again)
    async copyFallbackUrl() {
        if (!this.fallbackUrl) return;
        try {
            await navigator.clipboard.writeText(this.fallbackUrl);
            this.error = 'URL copied to clipboard. Open in browser from the Salesforce app menu.';
            this.fallbackUrl = null;
        } catch (e) {
            this.error = 'Tap and hold the URL below to copy it manually.';
            console.warn('Fallback clipboard copy failed', e);
        }
    }

    async initScanner() {
        const canUseCameraAPI = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
        if (this.isMobile && !canUseCameraAPI) {
            return;
        }

        // Create a container on document.body so Html5Qrcode (document.getElementById) can find it in communities
        if (!this._externalScannerContainer) {
            const id = 'scanner-' + Date.now();
            const container = document.createElement('div');
            container.id = id;
            container.style.minHeight = '260px';
            container.className = 'scanner-external';
            try {
                if (document && document.body) {
                    document.body.appendChild(container);
                } else if (document && document.documentElement) {
                    document.documentElement.appendChild(container);
                } else {
                    throw new Error('No document root available to attach scanner container');
                }
            } catch (appendErr) {
                console.warn('Failed to append scanner container to body, trying documentElement', appendErr);
                try {
                    document.documentElement.appendChild(container);
                } catch (e) {
                    console.error('Failed to attach scanner container, aborting initScanner', e);
                    this.error = 'Unable to attach scanner container in page DOM.';
                    return;
                }
            }
            this._externalScannerContainer = container;
        }

        const elementId = this._externalScannerContainer.id;

        // wait briefly for the element to be present in the document (retry)
        const found = await new Promise(resolve => {
            let attempts = 0;
            const iv = setInterval(() => {
                if (document.getElementById(elementId) || attempts++ > 10) {
                    clearInterval(iv);
                    resolve(!!document.getElementById(elementId));
                }
            }, 50);
        });

        if (!found) {
            this.error = 'Scanner container not available in page DOM; cannot initialize live scanner.';
            console.error('Element not found:', elementId);
            return;
        }

        // stop previous instance if any
        if (this.html5QrCode) {
            try { this.html5QrCode.stop(); } catch (e) { /* ignore */ }
            try { this.html5QrCode.clear && this.html5QrCode.clear(); } catch(e){/*ignore*/}
            this.html5QrCode = null;
        }

        try {
            this.html5QrCode = new Html5Qrcode(elementId);
            this.html5QrCode.start(
                { facingMode: "environment" },
                { fps: 10, qrbox: 250 },
                decodedText => {
                    try { this.html5QrCode.stop(); } catch(e){/*ignore*/}
                    this.fetchRecord(decodedText);
                },
                errorMessage => { /* scanning progress */ }
            ).catch(err => {
                this.error = 'Camera access error: ' + (err && err.message ? err.message : JSON.stringify(err));
                console.error(err);
            });
        } catch (err) {
            this.error = 'Failed to initialize live scanner: ' + (err && err.message ? err.message : JSON.stringify(err));
            console.error(err);
        }
    }

    openCamera() {
        const input = this.template.querySelector('.camera-input');
        if (input) input.click();
    }

    async handleFileChange(event) {
        const file = event.target.files && event.target.files[0];
        if (!file) return;

        this.error = null;
        // Prefer html5-qrcode file scan API if available
        try {
            if (this.html5QrCode && typeof this.html5QrCode.scanFile === 'function') {
                // many html5-qrcode versions expose scanFile / scanFileV2
                const result = await this.html5QrCode.scanFile(file, true);
                if (result && result.length) {
                    // result may be array or single string depending on version
                    const decoded = Array.isArray(result) ? result[0].decodedText || result[0] : result;
                    this.fetchRecord(typeof decoded === 'object' ? decoded.decodedText || decoded : decoded);
                    return;
                }
                if (result && result.decodedText) {
                    this.fetchRecord(result.decodedText);
                    return;
                }
            }
        } catch (e) {
            // ignore and fall back to canvas decode
            console.warn('scanFile failed, falling back to canvas decode', e);
        }

        // Fallback: read image into canvas and decode with a JS decoder
        try {
            const dataUrl = await this.readFileAsDataUrl(file);
            const img = document.createElement('img');
            img.src = dataUrl;
            await new Promise(res => img.onload = res);

            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth || img.width;
            canvas.height = img.naturalHeight || img.height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);
            const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);

            // TODO: plug in a JS decoder (e.g., jsQR) here:
            // const qrResult = jsQR(imageData.data, canvas.width, canvas.height);
            // if (qrResult && qrResult.data) { this.fetchRecord(qrResult.data); return; }

            this.error = 'No client decoder available. Add jsQR (static resource) and decode imageData, or use html5-qrcode scanFile API.';
        } catch (err) {
            this.error = 'Failed to process image: ' + (err && err.message ? err.message : JSON.stringify(err));
            console.error(err);
        } finally {
            // clear input so same file can be picked again
            event.target.value = '';
        }
    }

    readFileAsDataUrl(file) {
        return new Promise((res, rej) => {
            const fr = new FileReader();
            fr.onload = () => res(fr.result);
            fr.onerror = rej;
            fr.readAsDataURL(file);
        });
    }

    fetchRecord(recordId) {
        // Normalize and log the identifier we will send to Apex
        const identifier = this.normalizeIdentifier(recordId);
        console.log('QR decoded -> identifier:', { raw: recordId, normalized: identifier });

        getProductById({ identifier })
            .then(result => {
                if (result) {
                    this.product = result;
                    this.error = null;
                } else {
                    this.product = null;
                    this.error = 'No product found for this QR code';
                }
            })
            .catch(err => {
                this.product = null;
                this.error = 'Error fetching record';
                console.error(err);
            });
    }

    // Convert 15-char Salesforce Id to 18-char suffix
    to18(id15) {
        if (!id15 || id15.length !== 15) return id15;
        const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
        let suffix = '';
        for (let i = 0; i < 3; i++) {
            let flags = 0;
            for (let j = 0; j < 5; j++) {
                const c = id15[i * 5 + j];
                if (c >= 'A' && c <= 'Z') {
                    flags |= (1 << j);
                }
            }
            suffix += base32.charAt(flags);
        }
        return id15 + suffix;
    }

    normalizeIdentifier(payload) {
        if (!payload || typeof payload !== 'string') return payload;
        const trimmed = payload.trim();

        // Try URL extraction
        try {
            const u = new URL(trimmed);
            const params = ['id', 'recordId', 'productId'];
            for (const p of params) {
                const v = u.searchParams.get(p);
                if (v) return v.length === 15 ? this.to18(v) : v;
            }
            const seg = u.pathname.split('/').filter(Boolean).pop();
            if (seg && /[A-Za-z0-9]{15,18}/.test(seg)) {
                const found = seg.match(/[A-Za-z0-9]{15,18}/)[0];
                return found.length === 15 ? this.to18(found) : found;
            }
        } catch (e) {
            // not a URL
        }

        // Direct id in payload
        const idMatch = trimmed.match(/[A-Za-z0-9]{15,18}/);
        if (idMatch) {
            const found = idMatch[0];
            return found.length === 15 ? this.to18(found) : found;
        }

        // fallback: product code or raw text
        return trimmed;
    }

    disconnectedCallback() {
        // cleanup scanner and external container
        if (this.html5QrCode) {
            try { this.html5QrCode.stop(); } catch (e) { /* ignore */ }
            try { this.html5QrCode.clear && this.html5QrCode.clear(); } catch(e){/*ignore*/}
            this.html5QrCode = null;
        }
        if (this._externalScannerContainer) {
            try {
                if (typeof this._externalScannerContainer.remove === 'function') {
                    this._externalScannerContainer.remove();
                } else {
                    const parent = this._externalScannerContainer.parentNode;
                    if (parent && parent.contains && parent.contains(this._externalScannerContainer)) {
                        parent.removeChild(this._externalScannerContainer);
                    }
                }
            } catch (e) {
                // swallow DOM race errors
                console.warn('Failed to remove external scanner container', e);
            } finally {
                this._externalScannerContainer = null;
            }
        }
    }
}