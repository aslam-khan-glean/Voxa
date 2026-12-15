const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("voxa", {
  platform: process.platform,
  onState: (cb) => {
    const listener = (_event, state) => cb(state);
    ipcRenderer.on("voxa:state", listener);
    return () => ipcRenderer.removeListener("voxa:state", listener);
  },
  getState: () => ipcRenderer.invoke("voxa:state:get"),
  toggle: () => ipcRenderer.invoke("voxa:toggle"),
  cancel: () => ipcRenderer.invoke("voxa:cancel"),
  completeAudio: (payload) => ipcRenderer.invoke("voxa:audio", payload),
  fail: (message) => ipcRenderer.invoke("voxa:fail", message),
  overlayHover: (hovering) => ipcRenderer.send("voxa:overlay-hover", hovering),
  onResult: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on("voxa:result", listener);
    return () => ipcRenderer.removeListener("voxa:result", listener);
  },
  getSettings: () => ipcRenderer.invoke("voxa:settings:get"),
  getUpdates: () => ipcRenderer.invoke("voxa:updates:get"),
  setUpdates: (patch) => ipcRenderer.invoke("voxa:updates:set", patch),
  runUpdate: () => ipcRenderer.invoke("voxa:updates:run"),
  onUpdates: (cb) => {
    const listener = (_event, state) => cb(state);
    ipcRenderer.on("voxa:updates", listener);
    return () => ipcRenderer.removeListener("voxa:updates", listener);
  },
  setSettings: (patch) => ipcRenderer.invoke("voxa:settings:set", patch),
  getHistory: () => ipcRenderer.invoke("voxa:history:get"),
  clearHistory: () => ipcRenderer.invoke("voxa:history:clear"),
  deleteHistory: (id) => ipcRenderer.invoke("voxa:history:delete", id),
  pasteHistory: (id) => ipcRenderer.invoke("voxa:history:paste", id),
  addDictionary: (entry) => ipcRenderer.invoke("voxa:dictionary:add", entry),
  updateDictionary: (entry) => ipcRenderer.invoke("voxa:dictionary:update", entry),
  removeDictionary: (id) => ipcRenderer.invoke("voxa:dictionary:remove", id),
  editHistory: (patch) => ipcRenderer.invoke("voxa:history:edit", patch),
  undoCorrections: (id) => ipcRenderer.invoke("voxa:history:undo-corrections", id),
  getSuggestions: () => ipcRenderer.invoke("voxa:learning:suggestions"),
  approveSuggestion: (term) => ipcRenderer.invoke("voxa:learning:approve", term),
  dismissSuggestion: (term) => ipcRenderer.invoke("voxa:learning:dismiss", term),
  clearLearning: () => ipcRenderer.invoke("voxa:learning:clear"),
  diffCorrections: (patch) => ipcRenderer.invoke("voxa:corrections:diff", patch),
  saveCorrections: (pairs) => ipcRenderer.invoke("voxa:corrections:save", pairs),
  updateCorrection: (patch) => ipcRenderer.invoke("voxa:corrections:update", patch),
  removeCorrection: (id) => ipcRenderer.invoke("voxa:corrections:remove", id),
  addSnippet: (entry) => ipcRenderer.invoke("voxa:snippets:add", entry),
  updateSnippet: (entry) => ipcRenderer.invoke("voxa:snippets:update", entry),
  removeSnippet: (id) => ipcRenderer.invoke("voxa:snippets:remove", id),
  getPermissions: () => ipcRenderer.invoke("voxa:permissions:get"),
  requestMic: () => ipcRenderer.invoke("voxa:permissions:mic"),
  requestAccessibility: () => ipcRenderer.invoke("voxa:permissions:accessibility"),
  requestSpeech: () => ipcRenderer.invoke("voxa:permissions:speech"),
  requestAutomation: () => ipcRenderer.invoke("voxa:permissions:automation"),
  openPermissionSettings: (pane) => ipcRenderer.invoke("voxa:permissions:open", pane),
  getSetupStatus: () => ipcRenderer.invoke("voxa:setup:status"),
  finishSetup: () => ipcRenderer.invoke("voxa:setup:done"),
  onHistory: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on("voxa:history", listener);
    return () => ipcRenderer.removeListener("voxa:history", listener);
  },
  captureShortcut: (kind) => ipcRenderer.invoke("voxa:shortcuts:capture", kind),
  cancelCapture: () => ipcRenderer.invoke("voxa:shortcuts:cancel"),
  checkShortcut: (kind, combo) => ipcRenderer.invoke("voxa:shortcuts:check", { kind, combo }),
  restoreShortcuts: () => ipcRenderer.invoke("voxa:shortcuts:restore"),
  setShortcut: (kind, combo) => ipcRenderer.invoke("voxa:shortcuts:set", { kind, combo }),
  onCapture: (cb) => {
    const listener = (_event, payload) => cb(payload);
    ipcRenderer.on("voxa:capture", listener);
    return () => ipcRenderer.removeListener("voxa:capture", listener);
  },
});
