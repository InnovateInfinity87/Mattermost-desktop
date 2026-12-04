# src/app/ — High-Level App Modules

Windows, tabs, modals, menus, and Calls integration. These modules sit between the main process (OS-level) and the renderer (React UI).

## Key modules

### Windows

- **`BaseWindow`** (`windows/baseWindow.ts`): Wraps `BrowserWindow` with standard behavior — bounds persistence, context menu, loading screen, URL view, secure input toggling, and keyboard shortcut handling. Most app windows should use `BaseWindow` rather than raw `BrowserWindow`.
- **`MainWindow`** (`mainWindow/mainWindow.ts`): Primary `BrowserWindow` — creation, bounds persistence, fullscreen, focus.
- **`PopoutManager`** (`windows/popoutManager.ts`): Popout windows for views (RHS, boards). Creates `BaseWindow` instances that are isolated to a specific URL.

To add a new window: create a class using `BaseWindow` (or raw `BrowserWindow` for specialized cases like frameless/transparent). Singleton pattern if only one instance needed. Set preload via `getLocalPreload('internalAPI.js')`, load content via `mattermost-desktop://renderer/myPage.html`, and attach navigation guards.

### Menus (`menus/`)

`MenuManager` (`index.ts`) builds the application menu and tray context menu, and rebuilds them when config, tabs, views, or threads change. Each top-level menu (File, Edit, View, History, Threads, Window, Help) has its own factory function in `appMenu/`. The tray context menu is in `tray.ts`.

To add a menu item: find the appropriate factory function in `appMenu/` (e.g., `view.ts` for the View menu), add a `MenuItemConstructorOptions` entry, and wire it to an IPC event or direct main process action. The menu rebuilds automatically on relevant state changes.

### Threads (`threads/`)

A thread popout (`/_popout/thread/{team}/{postId}`, see `parseThreadPopoutPath`) is tracked as a thread. With the `openThreadsAsTiles` setting on, it opens as a tile in the main window instead of its own window, and the external preload moves a thread opened in the web app's right-hand sidebar to a tile (`OPEN_SIDEBAR_THREAD_AS_TILE`); with it off, threads behave as upstream.

- **`ThreadManager`** (`threads/threadManager.ts`): Registry of the threads that have a view (tile, minimized tile or window) or are pinned. Fetches the root post once for the title and channel, persists pins in `threads.json` keyed by server URL, and emits `THREADS_UPDATED`.
- **`TileManager`** (`threads/tileManager.ts`): Owns `ViewType.TILE`. Keeps one layout tree per server (`common/tiling/layout.ts`), places the tiles and, through `TabManager.setTabBoundsProvider`, the active tab, and implements the i3-style commands (focus, move, resize, split, zoom, minimize, tile ⇄ window). Sends `TILES_UPDATED` and the thread count to the main window renderer, which draws the tile headers and resize gutters (`TileFrames`, `ThreadsButton`). The renderer asks for both with `REQUEST_THREADS` once it listens. With `openThreadsAsTiles` off, the Threads menu and the top-bar buttons are not shown. `TileManager.init()` (called from `initialize.ts`) registers the bounds provider: the module is evaluated before `TabManager` because of the import cycle through `PopoutManager`, so its constructor must not touch `TabManager`.
- **Threads menu** (`menus/appMenu/threads.ts`): The thread list of the current server grouped by channel, followed by every tiling command with its accelerator: on `Ctrl+Alt` on macOS, and on `Alt` on Windows and Linux, where `Ctrl+Alt` is AltGr. `openThreadsMenu()` pops up the same list for the top-bar button (`OPEN_THREADS_MENU`). Commands are enabled when the current server has a thread view, not by focus: nothing rebuilds the menu when the focus moves between panes.

### System (`system/`)

**`TrayIcon`**: System tray icon — updates based on unread/mention/expired status. Platform-specific click behavior.

### Other modules

- **`NavigationManager`**: Deep linking (`mattermost://`) and browser history push from the web app.
- **`CallsWidgetWindow`**: Calls plugin widget — screen sharing, desktop sources, call lifecycle. Registers its own IPC handlers in constructor.
- **`ServerHub`**: Server management IPC — add/edit/remove server modals, URL validation.
- **`PopoutMenu`** (`popoutMenu.ts`): Context menu for popout windows and tabs — copy link, close, reopen in tab.

## Dependency constraints

`WebContentsManager` (`views/webContentsManager.ts`) is imported by both `TabManager` and `PopoutManager`. To avoid circular dependencies, **`WebContentsManager` must never import `TabManager` or `PopoutManager`**. When an IPC event needs view-type-specific handling, register listeners in both `TabManager` (guarded on `ViewType.TAB`) and `PopoutManager` (guarded on `ViewType.WINDOW`) rather than centralizing in `WebContentsManager`.

Thread modules import in one direction only: `menus` → `PopoutManager` → `TileManager` → {`ThreadManager`, `TabManager`}. `ThreadManager` is a registry and imports none of the others; `TabManager` knows nothing about tiles beyond two providers (the bounds of the active tab, and a pane to focus in its place) and two events (`TAB_FOCUSED` when the tab takes the focus, `TAB_SWITCH_REQUESTED` when a tab is asked for, which `TileManager` answers by showing the channel).

## Navigation model

Navigation is tightly controlled for security and UX:

- **`NavigationManager`** (`src/app/navigationManager.ts`): Handles deep linking (`mattermost://` protocol) and `browserHistory.push` calls within individual server views.
- **External navigation**: Links to non-configured servers open in the user's default browser via `will-navigate`, `did-start-navigation`, and `setWindowOpenHandler`.
- **Magic link flow**: Exception path allowing passwordless login via magic links to navigate within the app.
- Navigation guards are centralized in `WebContentsEventManager` (`src/app/views/webContentEvents.ts`).

