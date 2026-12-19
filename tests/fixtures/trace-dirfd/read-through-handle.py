# #8 folder-handle control for scripts/ci-affected-tests-dirfd-proof.mjs. Run with the cwd in B: it opens a handle on
# the sibling directory A and reads fixture.json relative to that handle (openat(dirfd, "fixture.json")), so the read
# lands in A/fixture.json even though B and the root each have their own fixture.json.
import os
import sys

handle = os.open("../A", os.O_RDONLY | os.O_DIRECTORY)
try:
    data = os.open("fixture.json", os.O_RDONLY, dir_fd=handle)
    try:
        sys.stdout.write(os.read(data, 4096).decode("utf-8"))
    finally:
        os.close(data)
finally:
    os.close(handle)
