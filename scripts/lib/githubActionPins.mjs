/** Project archived action tags onto the current reviewed exact pins for source parity checks.
 *  All other fields and unknown refs remain unchanged; active source must be compared to this exact projection. */
export function projectReviewedActionPins(value, pins) {
    for (const [tag, pin] of Object.entries(pins)) {
        if (!/^[^@]+@v\d+$/.test(tag) || !/^[^@]+@[0-9a-f]{40}$/.test(pin) || tag.split('@')[0] !== pin.split('@')[0]) {
            throw new Error('invalid reviewed action pin');
        }
    }
    const visit = item => {
        if (Array.isArray(item)) return item.map(visit);
        if (!item || typeof item !== 'object') return item;
        return Object.fromEntries(Object.entries(item).map(([key, child]) => [key,
            key === 'uses' && typeof child === 'string' && Object.hasOwn(pins, child) ? pins[child] : visit(child)]));
    };
    return visit(value);
}
