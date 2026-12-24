/* eslint-env node */

/**
 * onnxruntime-web 1.14 (under @xenova/transformers) starts each helper thread from the TEXT of one of its own functions:
 * `var ortWasmThreaded=(function(){var _scriptDir;return ${factory.toString()}})();`. That function reads `_scriptDir`, which
 * the package ships un-minified for this reason. Our minifier renames it, the text then names a variable the helper thread
 * does not have, and the thread dies with a ReferenceError. In the meaning worker it was `u`, which stopped meaning-based
 * detection right after it said ready; in the speech worker it was `s`, a name the helper's own script happens to declare.
 *
 * A property of globalThis is never renamed. In the page and its workers it holds what `_scriptDir` held; in a helper thread
 * it is undefined, exactly what the package's own wrapper gives it there.
 */
const WRAPPER = 'var ortWasmThreaded=(function(){var _scriptDir;return ';
const NAME = 'globalThis.__ortScriptDir';

/** The package source with `_scriptDir` out of the minifier's reach, or null when the file has no threaded runtime. */
export function keepOrtScriptDir(code) {
    if (!code.includes(WRAPPER)) return null;
    return code
        .replaceAll('var _scriptDir,', 'var ')
        .replace(/(?<!var )\b_scriptDir\b/g, NAME);
}

/** For the app's plugins AND the workers' own plugins: they are separate builds. */
export function ortThreadScopePlugin() {
    return {
        name: 'speaksharp-ort-thread-scope',
        apply: 'build',
        enforce: 'pre',
        transform(code, id) {
            if (!/onnxruntime-web\/dist\/ort[^/]*\.js$/.test(id.split('?')[0])) return null;
            const fixed = keepOrtScriptDir(code);
            return fixed === null ? null : { code: fixed, map: null };
        },
        // A package update could change the wrapper, and the threads would break again without a word: fail the build instead.
        generateBundle(_options, bundle) {
            for (const chunk of Object.values(bundle)) {
                if (chunk.type === 'chunk' && chunk.code.includes('ortWasmThreaded=') && !chunk.code.includes(NAME)) {
                    this.error(`${chunk.fileName} carries the threaded ONNX runtime without the helper-thread fix (scripts/lib/ortThreadScope.mjs)`);
                }
            }
        },
    };
}
