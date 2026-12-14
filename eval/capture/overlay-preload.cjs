const { contextBridge, ipcRenderer } = require("electron");

let stateCb = null;
ipcRenderer.on("test:state", (_event, payload) => stateCb && stateCb(payload));

contextBridge.exposeInMainWorld("voxa", {
  onState: (cb) => {
    stateCb = cb;
  },
  getState: () => Promise.resolve({ state: "hidden" }),
  completeAudio: (payload) => ipcRenderer.invoke("test:audio", payload),
  fail: (message) => ipcRenderer.invoke("test:fail", message),
});
