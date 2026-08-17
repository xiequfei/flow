# Desktop is a plugin tree; Harness is a child

DeepSeek Harness already is the agent: models, tools, session log, loop, and the official web UI. Embedding its Cordis host inside Electron (native-module ABI, in-process plugins, a second loader) is a full product. Wrapping `dsh web` in a hardcoded BrowserWindow hides the thing we wanted to copy — everything is a plugin.

DeepShack's process is an empty Context plus `deepshack.json`. Window, tray, layout, catalog, and Harness are plugins. Harness spawns `dsh` with system Node so Electron never loads `dsh` native modules. A later in-process Cordis host can replace the `harness` plugin without changing the rest of the tree.
