# Desktop is a plugin tree; Harness is a bundled child

DeepSeek Harness already is the agent. Embedding its Cordis host inside Electron (native-module ABI, in-process plugins) is a full product. DeepShack stays an empty Context plus `deepshack.json`.

The `harness` plugin always spawns the bundled `dsh` CLI as a child. Packaged builds ship a Node binary and `@deepseek-ai/dsh` inside the `.app` so Electron never loads `dsh` native modules. An in-process Cordis host can still replace the `harness` plugin later without changing the rest of the tree.
