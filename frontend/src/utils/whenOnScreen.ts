/**
 * Calls `seen` once, when any part of `element` is in the viewport: at once if it already is, else when it is scrolled there.
 * The same test as the coaching card's rendered receipt (AISuggestions). After the returned stop, `seen` is never called.
 */
export function whenOnScreen(element: Element, seen: () => void): () => void {
    let done = false;
    const finish = () => { if (!done && element.isConnected) { done = true; seen(); } };
    if (typeof IntersectionObserver === 'undefined') {
        const rect = element.getBoundingClientRect();
        if (rect.bottom > 0 && rect.top < window.innerHeight) finish();
        return () => { done = true; };
    }
    const observer = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.target === element && entry.isIntersecting && entry.intersectionRatio > 0)) return;
        finish();
        observer.disconnect();
    }, { threshold: 0.01 });
    observer.observe(element);
    return () => { done = true; observer.disconnect(); };
}
