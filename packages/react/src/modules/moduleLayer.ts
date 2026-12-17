// What the parts inside a module that floats over the page know of its layer: whether it is shown, and whether it
// holds the browser's close request (closeRequest.ts). Panel, popup and full page mode hide their layer and keep the
// conversation mounted, so a part that holds something of the visitor's, as the dictation holds the microphone,
// reads here that the module closed. Outside such a module, as in the inline chat, the search bar or a host's own
// page built from the parts, the layer is always shown and holds no watcher.

import { createContext } from 'react';

export interface ModuleLayerState {
  shown: boolean;
  watched: boolean;
}

export const ALWAYS_SHOWN: ModuleLayerState = { shown: true, watched: false };

export const ModuleLayer = createContext<ModuleLayerState>(ALWAYS_SHOWN);
