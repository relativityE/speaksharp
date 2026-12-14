// J5.c local-stack receipt generator (Sam, ledger Dec 14: "take the J5.c local-stack evidence for late Retry Save and
// never-return cleanup. Use disposable local fixtures only; bind the receipt to the build, include a wrong-take or
// missing-cleanup control, and keep it distinct from hosted proof."). The generator is deliberately outside the default
// unit collection (its file is not *.test.*): it needs an installed native PostgreSQL toolchain and writes a receipt.
// Run: node_modules/.bin/vitest run --config tests/db/j5c-local-stack-receipt.vitest.config.mjs
import base from '../../frontend/vitest.config.mjs';

export default {
    ...base,
    test: {
        ...base.test,
        include: ['tests/db/j5c-local-stack-receipt.realpg.ts'],
        environment: 'node',
        setupFiles: [],
        coverage: { enabled: false },
        testTimeout: 900_000,
        hookTimeout: 900_000,
        sequence: undefined,
    },
};
