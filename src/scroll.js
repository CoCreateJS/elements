export function scrollRegistrations() {
    const positions = new WeakMap();
    const measurements = new WeakMap();

    function getScrollState(event, target) {
        if (!event || typeof event !== "object" || event.type !== "scroll") return {};
        const element = target?.nodeType === 9 ? target.scrollingElement : target;
        if (!element) return {};

        const cached = measurements.get(event);
        if (cached?.element === element) return cached.state;

        const position = element.scrollTop;
        const previous = positions.get(element) ?? position;
        const top = position <= 3;
        const bottom = position + element.clientHeight >= element.scrollHeight - 3;
        const state = {
            top,
            bottom,
            middle: !top && !bottom,
            up: position < previous,
            down: position > previous
        };

        positions.set(element, position);
        measurements.set(event, { element, state });
        queueMicrotask(() => measurements.delete(event));
        return state;
    }

    const registrations = {
        scroll: { events: ["scroll"] },
        "scroll-end": { events: ["scrollend"] }
    };
    for (const direction of ["up", "down", "top", "middle", "bottom"]) {
        registrations[`scroll-${direction}`] = {
            events: ["scroll"],
            callback: (event, target) => getScrollState(event, target)[direction]
        };
    }
    return registrations;
}
