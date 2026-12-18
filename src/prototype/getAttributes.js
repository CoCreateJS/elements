import { getAttributes as baseGetAttributes } from "@cocreate/utils";

export function getAttributes() {
    if (this?.nodeType !== 1)
        throw new TypeError("getAttributes must be called on an Element instance");

    return baseGetAttributes(this);
}

if (!Element.prototype.getAttributes)
    Element.prototype.getAttributes = getAttributes;
