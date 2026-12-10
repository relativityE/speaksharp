import http from 'node:http';
import { readFileSync } from 'node:fs';

const pins = JSON.parse(readFileSync(new URL('../src/services/transcription/selfHostedAssetPins.json', import.meta.url), 'utf8'));
const manifest = JSON.parse(readFileSync(new URL('../public/models/manifest.json', import.meta.url), 'utf8'));
const CRITICAL_ASSETS = [
    { path: '/models/tokenizer.json', bytes: manifest.models['tokenizer.json'].size },
    ...pins.files.map(({ path, bytes }) => ({ path: pins.servedFrom + '/' + path, bytes })),
];

async function verifyAsset({ path, bytes }) {
    const assetUrl = new URL(path, 'http://localhost:5173');
    return new Promise((resolve) => {
        const req = http.request(assetUrl, { method: 'HEAD' }, (res) => {
            const valid = res.statusCode === 200 && Number(res.headers['content-length']) === bytes;
            console.log((valid ? 'OK' : 'FAIL') + ' ' + path + ' - ' + res.statusCode + ' (' + (res.headers['content-length'] ?? 'unknown') + ' bytes)');
            resolve(valid);
            res.resume();
        });
        req.on('error', (error) => {
            console.error('FAIL ' + path + ' - UNREACHABLE (' + error.message + ')');
            resolve(false);
        });
        req.end();
    });
}

const results = await Promise.all(CRITICAL_ASSETS.map(verifyAsset));
if (results.every(Boolean)) {
    console.log('All critical assets verified');
} else {
    console.error('Some critical assets are missing or have the wrong size; verify pnpm dev is running.');
    process.exitCode = 1;
}
