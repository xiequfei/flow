# DeepShack

A desktop whose running product is a plugin tree. DeepSeek Harness is one plugin in that tree, not the application.

## Language

**Plugin**:
A module that mounts into a Context, may inject services, and registers reversible effects. Window, tray, layout, catalog, and the Harness child are plugins. There is no non-plugin feature surface.
_Avoid_: extension, addon, module (when you mean a Plugin), wrapper

**Context**:
The live repository of services, events, and mounted plugins. The only thing the process owns besides the composition file.
_Avoid_: app, core, kernel (in speech — the file may still be named kernel), host

**Service**:
A named capability on the Context (`window`, `layout`, `harness`, `tray`). Plugins depend on services, not on other plugins' files.
_Avoid_: singleton, API, manager

**Composition**:
The ordered list of plugins DeepShack boots, stored in `deepshack.json`. Replacing a row replaces that part of the product.
_Avoid_: config, manifest, plugin list

**Effect**:
A registration that unwinds when its plugin unloads (window, child process, listener, tray item).
_Avoid_: cleanup, hook (when you mean the disposer)

**Harness**:
DeepSeek Harness (`dsh`): the agent runtime with its own Cordis plugin tree. DeepShack does not fork it. The `harness` plugin spawns it as a child and loads its web surface.
_Avoid_: agent, dsh (in product speech), DeepShack (they are not the same thing)

**Workbench**:
The plugin that puts the Harness web surface in the main slot. Not the desktop itself.
_Avoid_: browser, webview, the app
