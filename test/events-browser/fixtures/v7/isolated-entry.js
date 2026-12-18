import CoCreateEvents, { createEngine } from "../../../../src/events.js";
import { queryElements } from "@cocreate/utils";

CoCreateEvents.disconnect();
window.CoCreateIsolated = {
    createEngine(root, dependencies = {}) {
        return createEngine(root, { queryElements, ...dependencies });
    }
};
