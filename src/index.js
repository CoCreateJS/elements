/********************************************************************************
 * Copyright (C) 2023 CoCreate and Contributors.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 ********************************************************************************/

/**
 * Commercial Licensing Information:
 * For commercial use of this software without the copyleft provisions of the AGPLv3,
 * you must obtain a commercial license from CoCreate LLC.
 * For details, visit <https://CoCreateJS.com/licenses/> or contact us at sales@CoCreateJS.com.
 */
import "./prototype/index.js";
import actions from "./actions.js";
import * as awareness from "./awareness.js";
import * as getData from "./get-data.js";
import * as formHandler from "./formHandler.js";
import * as iframeHandler from "./iframeHandler.js";
import * as hrefHandler from "./hrefHandler.js";
import events from "./events.js";
import "./video.js";

const { reset } = formHandler;

export { actions, awareness, getData, formHandler, iframeHandler, hrefHandler, events, reset };

export default {
    actions,
    awareness,
    getData,
    formHandler,
    iframeHandler,
    hrefHandler,
    events,
    reset
};
