# Crashboard

Crashboard is a standalone desktop task board with a checklist, due-date calendar, priorities, notes, and task links. It saves changes on your device. You can optionally sync to a private backend over SSH.

## Build and open the app

### macOS

You need macOS 13.3 or later and the Xcode Command Line Tools. Run `xcode-select --install` if the tools are missing.

```sh
./build.sh
open dist/Crashboard.app
```

The build uses your Mac’s CPU architecture by default. Set `CRASHBOARD_ARCH=arm64` for Apple silicon or `CRASHBOARD_ARCH=x86_64` for Intel. The resulting app is ad hoc signed for local use.

### Windows

Install Node.js 22.12 or later. From PowerShell in the repository, run these commands.

```powershell
npm.cmd ci
npm.cmd run build:windows
```

Open `dist/Crashboard-win32-x64/Crashboard.exe` on an x64 machine. For Windows on ARM, run `npm.cmd run build:windows -- arm64` and open the executable in `dist/Crashboard-win32-arm64/`. Keep the whole output folder together because the executable loads its bundled runtime and resources from that folder.

### Linux

Install Node.js 22.12 or later on a graphical Linux system. From the repository, run these commands.

```sh
make linux
./dist/Crashboard-linux-x64/Crashboard
```

For an ARM64 build, use `make linux ARCH=arm64` and run `./dist/Crashboard-linux-arm64/Crashboard`. To build without Make, run `npm ci` and `npm run build:linux`. Keep the output folder together. On a minimal Linux installation, install your distribution’s GTK and NSS runtime libraries before opening the app.

### Make targets

| Target | Result |
| --- | --- |
| `make mac` | Native macOS app at `dist/Crashboard.app` |
| `make windows ARCH=x64` | Windows x64 app folder |
| `make linux ARCH=x64` | Linux x64 app folder |
| `make test` | Desktop and backend tests |

For the Windows and Linux builds, the default target architecture follows the Node.js installation used for the build. Set `ARCH=x64` or `ARCH=arm64` explicitly when building for another machine.

## Use Crashboard

Crashboard starts in local-only mode. Choose **Board → New Task** to create a task. In Checklist view, drag a card’s handle to set its priority, or focus the handle and use the arrow keys. Calendar view organizes tasks by due date.

## Set up a sync backend

The backend needs a machine with an SSH server, a user account you control, and Python 3.10 or later. Install the OpenSSH client on the desktop machine to use sync. The app uses your SSH client’s configured host, key, and trusted host key. The backend runs when the app invokes it over SSH. It has no separate HTTP service to start.

1. Add an SSH alias to `~/.ssh/config` on your computer. On Windows, use `%USERPROFILE%\.ssh\config`. Replace the example hostname and user with ones you control.

   ```sshconfig
   Host board-server
       HostName board.example.net
       User board
   ```

   Verify the host key when you first connect. Then confirm you can connect without typing a password or passphrase. If your key has a passphrase, make it available to your SSH agent or, on macOS, Keychain.

   ```sh
   ssh board-server 'python3 --version'
   ssh -o BatchMode=yes -o StrictHostKeyChecking=yes board-server 'python3 --version'
   ```

2. From this repository on your computer, install the backend in that account and initialize its private storage. Run the same install command to update the backend later.

   ```sh
   ssh board-server 'mkdir -p "$HOME/.local/lib/crashboard"'
   scp backend/crashboard_backend.py board-server:.local/lib/crashboard/backend.py
   ssh board-server 'python3 -I "$HOME/.local/lib/crashboard/backend.py" --init'
   ```

   The backend creates an empty SQLite board under `~/.local/share/crashboard/`. Give each independent board its own backend account. To share the same board between computers you control, configure each one to connect to the same backend account.

3. Quit Crashboard. Create `config.json` in the matching app data folder and add your SSH alias.

   | Platform | App data folder |
   | --- | --- |
   | macOS | `~/Library/Application Support/Crashboard/` |
   | Windows | `%APPDATA%\Crashboard\` |
   | Linux | `$XDG_CONFIG_HOME/Crashboard/` or `~/.config/Crashboard/` by default |

   ```json
   {
     "sshTarget": "board-server"
   }
   ```

   Reopen the app and choose **Board → Sync Now**. Wait for **Synced to Crashboard**. If you plan to start a synced board, configure the backend before adding tasks. Each SSH target has its own local cache, separate from the local-only board. To switch back to that board, remove `sshTarget` and reopen the app.

Crashboard queues edits made while disconnected and retries while the app is open. Edits to different fields on the same task merge. If two clients edit the same field, the app lets you keep the local edit or use the backend version. The app stores its local data in the `Boards` subfolder of the app data folder. Keep that folder and the backend data directory private. To back up a running backend, use SQLite’s backup command or backup API so the copy includes committed changes in its write-ahead log.

### Optional daily briefing

For a self-managed briefing, put a `briefing.json` file in the backend data directory. Crashboard caches the latest briefing it received. You can update the file manually or replace it atomically from your own scheduled job. The app displays whichever of `quote`, `stock`, and `headlines` you supply. Timestamps use ISO 8601.

```json
{
  "updated_at": "2026-01-01T12:00:00Z",
  "quote": {
    "text": "Make time for the work that matters."
  },
  "stock": {
    "symbol": "EXAMPLE",
    "currency": "USD",
    "price": 100,
    "change_percent": 1.2,
    "market_at": "2026-01-01T12:00:00Z"
  },
  "headlines": [
    {
      "title": "Example headline",
      "category": "News",
      "source": "Example",
      "url": "https://example.com/"
    }
  ]
}
```

## Run tests

```sh
npm test
python3 -m unittest discover -s backend -v
```

The tests create disposable boards in temporary directories.
