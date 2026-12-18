# Patchpad

A fast, dark text editor for people who live in config files. Think notepad, but it reads your `~/.ssh/config`, edits files on your servers over SFTP, and understands the IPs, subnets and MAC addresses in what you're looking at.

![Patchpad editing an nginx config on a production server, with a subnet tooltip open](docs/screenshot.png)

## Features

**Network-aware highlighting**
- IPv4 addresses, CIDR ranges and MAC addresses are highlighted in any file, colored by type (private, public, loopback/link-local, MAC).
- Hover one for details: network, usable range, broadcast, netmask, wildcard and host count for a subnet; the address range and class for a single IP, plus which subnet in your open tabs it falls inside; vendor, OUI, unicast/multicast and local/global scope for a MAC.
- MAC vendors come from a bundled copy of the IEEE OUI registry (MA-L, MA-M and MA-S), so lookups work offline.
- `Ctrl I` pins the tooltip for whatever is under the cursor.

![MAC vendor lookup](docs/mac-lookup.png)

**Remote files over SFTP**
- The Servers list is read from `~/.ssh/config` (including `Include`, wildcards and multiple `IdentityFile` lines). There's nothing to set up inside Patchpad.
- Authentication uses your ssh-agent first, then the key files from your config or the default `~/.ssh/id_*` keys. Patchpad never asks for or stores a password.
- Host keys are checked against `~/.ssh/known_hosts`. A new host shows its SHA256 fingerprint and is only added after you accept it. A changed host key is refused outright.
- Saves are atomic: the new contents go to a temp file next to the original, keeping its permissions and owner, then replace it in one step. A half-written config never lands on the server.
- If someone else changed the file since you opened it, Patchpad stops and asks whether to reload their version, overwrite it, or cancel.
- Hosts with `prod` in the name are marked **production** (right-click a host to toggle it). Production tabs, the path bar and the status bar turn red, and the first save in each tab asks for confirmation.

**Editor**
- Syntax highlighting for Python, JavaScript, TypeScript, PHP, SQL, JSON, YAML, Markdown, shell, nginx, HTML, CSS, TOML, INI/.env, Dockerfile and more. The language is detected from the file name, path (`sites-available/…`), shebang and contents, and can be changed from the status bar.
- A collapsible sidebar (the button at the left of the tab bar, or `Ctrl B`), remembered between launches.
- Tabs that shrink to share the tab bar as the window narrows, find and replace, go to line, code folding, bracket matching, multiple cursors.
- Word wrap, on by default: long lines wrap to the window width and keep one line number (`Alt Z` turns it off).
- JetBrains Mono.
- Ten color themes, switched from the command palette (see [Themes](#themes)).
- Zoom the whole window with `Ctrl +`, `Ctrl -` and `Ctrl 0`, or `Ctrl` and the mouse wheel. The zoom level is remembered between launches.
- The window remembers its size, position and maximized state, and shrinks to fit when it opens on a smaller screen.
- Keeps LF or CRLF line endings the way the file had them.

**File and Scratch modes**
- **File** tabs are ordinary files that save when you press `Ctrl S`.
- **Scratch** notes save themselves as you type to your notes folder (`~/.local/share/patchpad/notes` on Linux, `~/Library/Application Support/patchpad/notes` on macOS), so jotting down a VLAN plan or a MAC from a dead port takes no thought. A note can be turned into a real file with Save as.
- Patchpad opens straight into a blank scratch note, so you can start typing the moment it's up (unless you open files from the command line).
- Open tabs and notes come back when you reopen Patchpad.

## Themes

Open the command palette (`Ctrl K`), choose **Change theme** and pick one. The whole window changes at once (editor, sidebar, tabs, status bar, dialogs and tooltips), and Patchpad opens in the same theme next time.

![The ten themes](docs/themes.png)

| Theme | Look |
| --- | --- |
| Midnight (default) | Near-black with one blue accent, the original Patchpad look |
| Paper | Light: off-white with dark grey text |
| Graphite | Softer dark grey with lower contrast |
| Terminal | Pure black with a green accent |
| Dracula | Dark purple-grey with pink, purple and green |
| Nord | Cool arctic blue-greys |
| Gruvbox Dark | Warm retro browns with orange and yellow |
| Tokyo Night | Deep navy with soft blue and purple |
| Catppuccin Mocha | Soft pastels on a dark mocha base |
| Solarized Light | Light: warm cream |

Every theme keeps a clear red for production servers and its own readable colors for private and public IPs, loopback and link-local addresses, and MACs. The published themes use their own palettes for everything else; only those network colors are adjusted where the original red or orange was too dim on its background. The tests in `src/themes.test.ts` check text contrast for every theme.

To add a theme, add an entry to `THEMES` in `src/themes.ts` and run `npm test`.

## Install

Download the latest build from the [Releases](https://github.com/DesignedJJ/patchpad/releases) page.

### macOS

Open `Patchpad_x.y.z_universal.dmg` and drag Patchpad into Applications. It runs on Intel and Apple Silicon Macs with macOS 10.15 or newer.

The app isn't signed with an Apple developer certificate yet, so macOS blocks it the first time. To open it:

1. In Applications, right-click (or Control-click) Patchpad and choose **Open**.
2. Choose **Open** again in the warning.

On recent macOS versions, if there's no Open button, go to **System Settings > Privacy & Security**, scroll down to the note about Patchpad and click **Open Anyway**. You only need to do this once.

### Ubuntu and Debian

```sh
sudo apt install ./Patchpad_x.y.z_amd64.deb
```

That puts `patchpad` on your path and adds Patchpad to the app menu. You can also open files straight from a terminal:

```sh
patchpad /etc/nginx/sites-available/default notes.txt
```

### Other Linux

Use the AppImage, which needs no install:

```sh
chmod +x Patchpad_x.y.z_amd64.AppImage
./Patchpad_x.y.z_amd64.AppImage
```

The Linux builds are for x86_64 Ubuntu 22.04 and newer, and other distros with WebKitGTK 4.1.

## Keyboard shortcuts

On macOS, use `Cmd` wherever this says `Ctrl`.

| Keys | Action |
| --- | --- |
| `Ctrl K` / `Ctrl Shift P` | Command palette |
| `Ctrl O` | Open file |
| `Ctrl Shift O` | Open file on a server |
| `Ctrl N` | New scratch note |
| `Ctrl S` / `Ctrl Shift S` | Save / Save as |
| `Ctrl W` | Close tab |
| `Ctrl Tab`, `Ctrl PageDown` / `Ctrl PageUp` | Next / previous tab |
| `Ctrl I` | Subnet or MAC info at cursor |
| `Ctrl F` | Find and replace |
| `Ctrl G` | Go to line |
| `Ctrl B` | Show or hide the sidebar |
| `Alt Z` | Word wrap on or off |
| `Ctrl +` / `Ctrl -` / `Ctrl 0` | Zoom in / out / reset |

## Build from source

You need Rust (stable) and Node.js 20 or newer.

On Ubuntu, also install the Tauri system libraries:

```sh
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev pkg-config
```

On macOS, you need the Xcode Command Line Tools (`xcode-select --install`).

Then:

```sh
npm ci
npm run tauri dev      # run with hot reload
npm run tauri build    # Linux: .deb and AppImage in src-tauri/target/release/bundle/
```

On a Mac, build the app and disk image with:

```sh
npm run tauri build -- --bundles app,dmg
```

For one build that runs on both Intel and Apple Silicon, first run `rustup target add aarch64-apple-darwin x86_64-apple-darwin`, then add `--target universal-apple-darwin`.

To build a Linux package that runs on older Ubuntu releases, build on the oldest one you want to support (the binary needs that release's glibc or newer).

### Releases

Pushing a version tag builds everything on GitHub Actions and attaches it to a GitHub Release:

```sh
git tag v0.1.3
git push origin v0.1.3
```

The workflow is in `.github/workflows/release.yml`. It builds a universal macOS `.dmg` and a Linux `.deb` and AppImage. Bump the version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json` before tagging a new one.

### Tests

```sh
npm test               # network parsing, subnet math, themes (Vitest)
npm run test:rust      # ssh config parsing and file handling (cargo test)
npm run build          # type check and production bundle
```

`scripts/test-sftp.sh` runs the live SFTP tests (connect, host key trust, atomic save, conflict detection, SFTP-only accounts) against a throwaway `sshd` on `127.0.0.1:2222`. It creates local users, so it only runs as root with `PATCHPAD_THROWAWAY_BOX=1` set. Use a disposable VM or container, never your own machine.

## Project layout

```
src/                 React + TypeScript front end
  App.tsx            window layout, tabs, palette, dialogs
  net.ts             IPv4 / CIDR / MAC parsing and subnet math
  netHighlight.ts    CodeMirror highlighting and tooltips
  themes.ts          the ten color themes and theme saving
  zoom.ts            window zoom levels, keys and saving
  languages.ts       language detection
src-tauri/src/       Rust back end
  sshconfig.rs       ~/.ssh/config parser
  remote.rs          SSH / SFTP sessions and atomic saves
  local.rs           local files and scratch notes
public/oui.txt       MAC vendor list (regenerate with `npm run oui`)
.github/workflows/   CI tests and release builds
```

## Known limits

- Hosts that need `ProxyJump` or `ProxyCommand` are listed but can't connect yet.
- Saving a file you can only change with `sudo` isn't supported. Patchpad saves as the SSH user.
- Keys protected by a passphrase must be loaded into ssh-agent first.
- Files larger than 10 MB, binary files and files that aren't UTF-8 text won't open.
- IPv6 addresses aren't highlighted yet.

## Credits

- Built with [Tauri](https://tauri.app), [CodeMirror](https://codemirror.net) and [React](https://react.dev). SSH and SFTP use libssh2 through the [ssh2](https://crates.io/crates/ssh2) crate.
- MAC vendor data from the IEEE Registration Authority, via the [oui-data](https://github.com/silverwind/oui-data) package (BSD 2-Clause, see `public/oui-LICENSE.txt`).
- [JetBrains Mono](https://www.jetbrains.com/lp/mono/) font, SIL Open Font License 1.1.
- Theme palettes, each under the MIT License:
  - [Dracula](https://draculatheme.com) by Dracula Theme
  - [Nord](https://www.nordtheme.com) by Arctic Ice Studio and Sven Greb
  - [Gruvbox](https://github.com/morhetz/gruvbox) by Pavel Pertsev
  - [Tokyo Night](https://github.com/enkia/tokyo-night-vscode-theme) by Enkia
  - [Catppuccin](https://catppuccin.com) by Catppuccin
  - [Solarized](https://ethanschoonover.com/solarized/) by Ethan Schoonover

  Midnight, Paper, Graphite and Terminal are Patchpad's own.

## License

MIT. See [LICENSE](LICENSE).
