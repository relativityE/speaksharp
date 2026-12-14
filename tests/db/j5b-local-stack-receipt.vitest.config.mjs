import base from '../../frontend/vitest.config.mjs';

// Runs only the J5.b local-stack receipt generator (outside the default collection: not *.test.*). It renders the session
// page's own hook and mic card, so it keeps the suite's jsdom environment and setup file; it drops the global coverage
// thresholds, which a single-file run cannot meet.
export default {
    ...base,
    test: {
        ...base.test,
        include: ['tests/db/j5b-local-stack-receipt.realpg.ts'],
        environment: 'jsdom',
        coverage: { enabled: false },
        testTimeout: 900_000,
        hookTimeout: 900_000,
        sequence: undefined,
    },
};
