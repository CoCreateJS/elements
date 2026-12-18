import editor from "../../../../../editor/src/index.js";
import CoCreateEvents from "../../../../src/events.js";

globalThis.CoCreate = globalThis.CoCreate || {};
globalThis.CoCreate.editor = editor;
window.CoCreateEventsUnderTest = CoCreateEvents;
