import CoCreateEvents, { createEngine } from "../../../../src/events.js";
import evaluate from "@cocreate/evaluate";
import { emit, queryElements } from "@cocreate/utils";
import { getAttributeAsync } from "../../../../src/prototype/getAttribute.js";

CoCreateEvents.disconnect();
window.CoCreateIsolated = {
    evaluate,
    emit,
    createEngine(root, dependencies = {}) {
        return createEngine(root, { queryElements, getAttributeAsync, ...dependencies });
    }
};
