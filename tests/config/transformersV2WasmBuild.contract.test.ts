// @vitest-environment node
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { createContext, runInContext } from 'node:vm';

import { transformSync } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { keepOrtScriptDir } from '../../scripts/lib/ortThreadScope.mjs';
import { ENGINE_FILE_BYTES } from '../../frontend/src/services/transcription/engines/engineFileArrival';

const viteConfig = readFileSync(resolve('frontend/vite.config.mjs'), 'utf8');

describe('Transformers.js v2 ORT build contract', () => {
    it('emits stable ORT 1.14 filenames for both the app and worker builds', () => {
        for (const filename of [
            'ort-wasm.wasm',
            'ort-wasm-threaded.wasm',
            'ort-wasm-simd.wasm',
            'ort-wasm-simd-threaded.wasm',
        ]) {
            expect(viteConfig).toContain(`'${filename}'`);
        }
        expect(viteConfig).toContain('return `assets/transformers-v2-ort/${sourceBaseName}`');

        const workerBlock = viteConfig.slice(
            viteConfig.indexOf('worker: {'),
            viteConfig.indexOf('server: {'),
        );
        expect(workerBlock).toContain('assetFileNames: assetFileName');
    });

    it('counts the engine file in the download bar at the installed package\'s real size', () => {
        const dist = dirname(createRequire(resolve('frontend/package.json')).resolve('@xenova/transformers/dist/ort-wasm.wasm'));
        const size = (variant: string) => statSync(resolve(dist, variant)).size;
        expect(size('ort-wasm-simd-threaded.wasm')).toBe(ENGINE_FILE_BYTES);
        const others = ['ort-wasm.wasm', 'ort-wasm-threaded.wasm', 'ort-wasm-simd.wasm'].map(size);
        expect(others.filter((bytes) => Math.abs(bytes / ENGINE_FILE_BYTES - 1) >= 0.1)).toEqual([]);
    });
});

/**
 * The helper threads of the multi-threaded runtime are started from the text of one of the package's functions. This minifies
 * the installed package as the build does, takes that text, and runs it where only a helper thread's globals exist.
 */
describe('Transformers.js v2 ORT helper threads after minification', () => {
    const fromTransformers = createRequire(createRequire(resolve('frontend/package.json')).resolve('@xenova/transformers'));
    const library = readFileSync(fromTransformers.resolve('onnxruntime-web/dist/ort-web.min.js'), 'utf8');

    /** What starting one helper thread throws, or null. */
    const startHelperThread = (source: string): string | null => {
        const opening = '(t,e,n)=>{'; // the package's own module that holds the threaded runtime
        const start = source.lastIndexOf(opening, source.indexOf('ENVIRONMENT_IS_PTHREAD')) + opening.length;
        const module = source.slice(start, source.indexOf('t.exports=r', start));
        const { code } = transformSync(`((t,e,n)=>{${module}return r})({},{},{g:{}})`, { minify: true, target: 'esnext' });
        const text = String(runInContext(code, createContext({})));
        expect(text).toContain('ENVIRONMENT_IS_PTHREAD');
        const thread = createContext({ importScripts: () => {}, postMessage: () => {}, location: { href: 'blob:x' }, URL, console, performance, WebAssembly, TextDecoder, SharedArrayBuffer });
        runInContext('globalThis.self = globalThis', thread);
        runInContext(`var ortWasmThreaded=(function(){var _scriptDir;return ${text}})();`, thread);
        const memory = new WebAssembly.Memory({ initial: 256, maximum: 65536, shared: true });
        try {
            Object.assign(thread, { memory });
            runInContext('ortWasmThreaded({ ENVIRONMENT_IS_PTHREAD: true, wasmMemory: memory, buffer: memory.buffer, instantiateWasm: () => ({}) })', thread);
            return null;
        } catch (error) {
            return String(error);
        }
    };

    it('starts with the build fix, and dies on a renamed variable without it', () => {
        expect(startHelperThread(library)).toMatch(/^ReferenceError: \w+ is not defined$/);
        const fixed = keepOrtScriptDir(library);
        expect(fixed).not.toBeNull();
        expect(startHelperThread(fixed!)).toBeNull();
    });

    it('leaves the package\'s own wrapper alone and no other use of the renamed variable', () => {
        const rest = keepOrtScriptDir(library)!.replaceAll('var ortWasmThreaded=(function(){var _scriptDir;return ', '');
        expect(rest).not.toMatch(/\b_scriptDir\b/);
        expect(keepOrtScriptDir('export const nothing = 1;')).toBeNull();
    });

    it('is applied to the app build and to the workers\' own build', () => {
        expect(viteConfig.match(/ortThreadScopePlugin\(\)/g)).toHaveLength(2);
        expect(viteConfig).toContain('plugins: () => [ortThreadScopePlugin()]');
    });
});
