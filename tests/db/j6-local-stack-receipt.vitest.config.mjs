import base from '../../frontend/vitest.config.mjs';

// Runs only the J6 local-stack receipt generator (outside the default collection: not *.test.*), in node, without the
// suite's jsdom setup or global coverage thresholds, which a single-file run cannot meet.
export default {
    ...base,
    test: {
        ...base.test,
        include: ['tests/db/j6-local-stack-receipt.realpg.ts'],
        environment: 'node',
        setupFiles: [],
        coverage: { enabled: false },
        testTimeout: 900_000,
        hookTimeout: 900_000,
        sequence: undefined,
    },
};
