// node:test reporter for the nightly suite: leaf-test outcomes per test file, as JSON. Suites are not tests.
// test_nightly_suite.py compares these against each file's own `// expected-tests: N` declaration.
export default async function* nightlyTestCounts(source) {
    const perFile = {};
    for await (const event of source) {
        if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
        const data = event.data;
        if (data.details?.type === 'suite') continue;
        const row = (perFile[data.file ?? '<unknown>'] ??= { pass: 0, fail: 0, skip: 0, todo: 0 });
        if (data.skip) row.skip += 1;
        else if (data.todo) row.todo += 1;
        else if (event.type === 'test:pass') row.pass += 1;
        else row.fail += 1;
    }
    yield `${JSON.stringify(perFile)}\n`;
}
