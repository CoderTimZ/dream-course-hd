# Dream Course HD

**[Play Dream Course HD in Your Browser](https://kdc.timz.me/)**

Dream Course HD runs Kirby's Dream Course for SNES in a browser using WebAssembly. WebGL 2 renders the courses with an adjustable camera, orthographic or perspective projection and optional geometry anti-aliasing. Play locally or invite friends to play or spectate over Netplay.

**Bring your own ROM.** Each player and spectator opens their own copy in the browser. The repository contains no cartridge image.

<p align="center">
  <a href="https://www.youtube.com/watch?v=YtRTHUNRZAM">
    <img src="https://i.ytimg.com/vi/YtRTHUNRZAM/maxresdefault.jpg" width="640" alt="Dream Course HD — A New Perspective"><br>
    <strong>▶ Watch the Trailer on YouTube</strong> (4K60 · 0:42)
  </a>
</p>

## License

Dream Course HD's original code and assets use [GNU GPL version 3 only](LICENSE) with an [additional permission to link with Snes9x](NOTICE.txt). [xBRZ 1.9](vendor/xbrz/xbrz.h) has its own Snes9x linking exception.

**The player includes Snes9x, which has separate [noncommercial terms](licenses/Snes9x.txt).** The [MIT declaration for the WebAssembly wrapper](licenses/Snes9x-WASM.txt) does not replace those terms. Keep the notices and matching source available when distributing the player. Game content belongs to its respective owners.

## Quick Start

With Node.js 22 or newer and Git installed, run the following commands.

```sh
git clone https://github.com/CoderTimZ/dream-course-hd.git
cd dream-course-hd
npm ci
npm start
```

Open [the local player](http://127.0.0.1:8080/) and choose your ROM. For public invite links, see [Hosting Netplay](#hosting-netplay).

## Play

Open **dist/site/index.html** or **dist/index.html** directly in a browser with WebGL 2, or [play online](https://kdc.timz.me/). Click **Load ROM** or drop a .smc or .sfc file onto the player. Tested releases include the US and European versions of Kirby’s Dream Course, Japan’s Kirby Bowl and Grump’s Dream Course.

The HD renderer looks for course geometry, sprite tables and game memory references automatically. Other hacks may work if they retain these structures. Changes to the engine or data formats can prevent detection or cause rendering errors. Special Tee Shot is unsupported. Use an extracted ROM of 1–4 MiB, optionally with a 512-byte copier header.

The ROM stays on your device. The browser keeps a local copy in IndexedDB when available. The player saves your position every 5 seconds during play and when you pause or leave. Open the same ROM to resume. **Reset** beside **Eject ROM** restarts the system and clears that position while keeping your in-game battery save. **Eject ROM** removes the local ROM copy and keeps both saves. Only the original room creator saves Netplay progress.

Each ROM has separate saves based on its digest, ignoring the copier header. Camera settings, graphics options, and controller mappings are shared across ROMs. Each browser profile and site origin has separate storage. Private browsing, clearing site data, or moving the local file may require choosing the ROM again.

## Mobile and Offline Play

In portrait, the game uses the full available width while keeping its aspect ratio. The mobile player has no frame border. Fullscreen keeps the touch controls visible in both orientations. On devices without native fullscreen, the button switches to an in-page view.

To install the hosted player, use **Install App** or **Add to Home Screen** in your browser. Open the game online once and select your ROM before playing offline. The service worker caches the player files separately from the ROM and battery saves. Netplay needs a connection.

## Build and Host

With Node.js 22 or newer, run `npm ci` once and `npm run build` from this directory. The build produces two versions.

- **Folder build** — Double-click **dist/site/index.html** with the other files alongside it, or upload the contents of **dist/site/** to an HTTPS static host. Local play loads `local-wasm.js` and hosted play loads `snes9x.wasm` and `xbrz.wasm`. All URLs are relative, so a subdirectory works too. Serve JavaScript as `text/javascript` and WebAssembly as `application/wasm`.
- **Single-file build** — Double-click **dist/index.html**. This file includes the player, emulator and fonts and can be moved on its own.

Visitors supply their own ROMs. Keep the project directory, ROMs, saves, tests and video exports private. HTTPS or localhost is needed for the browser's SHA-256 API when serving over the web.

For development, run `npm start` and open [the game](http://127.0.0.1:8080/). Set `PORT` if 8080 is occupied. Rebuild after changing the source to refresh both versions.

### Netplay

1. Open the hosted game, choose your ROM and select **Netplay → Create Room**. The room starts at the title using your current battery save. Once play begins, **Leave Room** lets the creator continue the shared game locally. Guests return to their own offline game.
2. Use **Copy Link** to invite friends. The invite also works when pasted into a tab already running the game. Each visitor supplies the same ROM version (matched by SHA-256 after header removal) and selects **Join Game** for an open seat or **Watch**. A full pair of seats puts new arrivals in the audience. No account is required. Anyone with the link can join.
3. Use your usual **Player 1** controls in either seat. Choose a one-player game to let everyone else watch. Both controllers work during two-player setup. On the course the game decides whose input counts. Each browser has independent graphics, camera and sound controls.
4. The host can pause the room or change seats in **Netplay**. Choosing an occupied seat swaps the two people. If the current player is away or their seat is empty, another visible tab keeps the game running with no buttons pressed. Spectators stay spectators until the host assigns them a seat.

Room inputs are applied locally by the active player, then relayed to everyone else. Network delay affects followers, two-player menu input and turn changes. The original creator’s tab caches a compressed emulator checkpoint about every five seconds. Refreshing or reconnecting in that tab restores the checkpoint, verifies it against the room's checksum and catches up with recent inputs. Guests, spectators, and browsers without a valid checkpoint replay the full input history in the background. A persistent mismatch stops playback in the affected browser. ROMs and emulator checkpoints stay in the browser.

**Save sharing** — The server keeps the creator’s initial 8 KiB battery save in memory alongside room membership, inputs and checksums. Everyone joining the room, including spectators, receives that starting save. Only the original creator’s browser writes room progress to its local battery save and automatic resume point. Starting a room and playing in it replaces the creator’s previous resume point for that ROM. If the creator leaves, a replacement host can manage the room but cannot save its progress. Guests’ local saves stay separate.

The server reserves disconnected seats for 30 seconds. Reloading in the same tab can reclaim the seat. When the host leaves or times out, a remaining member becomes host. Rooms support 12 people and about four hours of play. Empty rooms disappear after the reconnect window. Restarting the server drops all rooms.

### Hosting Netplay

`npm start` runs the game and room relay together on loopback. A localhost link only works on that computer. For a Linux VPS, clone the repository as above and run these commands from its root. Replace `play.example.org` with your site's hostname.

```sh
npm ci --omit=dev
PUBLIC_ORIGIN=https://play.example.org PORT=8080 npm start
```

This serves the player directly from `web/` without a build step. For continuous hosting, run `node server.js` under a process manager with the same working directory and environment. Run one relay process per site because rooms live in memory.

Point the hostname at the VPS and configure an HTTPS reverse proxy on the same machine. For example, this [Caddy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) site block forwards both HTTP requests and WebSocket upgrades.

```caddyfile
play.example.org {
    reverse_proxy 127.0.0.1:8080
}
```

Set `PUBLIC_ORIGIN` to the exact public HTTPS origin, including any nonstandard port. Preserve the browser's Host and Origin headers. If you serve the built frontend separately, publish only `dist/site/` and forward `/netplay` on that same origin to Node. Static hosting alone supports offline play only.

To check the deployment, create a room on the HTTPS site, open its invite link on another device, select a local ROM and choose **Watch**. Confirm that both browsers show the same roster and the same game.

### Rebuilding the HD Filter

The regular build uses the included `web/xbrz.wasm`. To recompile it, put Zig 0.14.1 on your PATH or set `ZIG` to the executable path. Run `npm run build:xbrz` followed by `npm run build`.

`vendor/xbrz` contains Zenju’s [xBRZ 1.9 source](https://sourceforge.net/projects/xbrz/files/xBRZ/xBRZ_1.9.zip/download) and license. The WebAssembly build uses a small on-demand cache for the same rounded color distances as the original 64 MiB lookup table. `bridge.cpp` handles channel order and partial updates. Open **Controls** to download **Licenses** and **Source Code**. The server and folder build provide `NOTICE.txt` and `source.txt`. The single-file build embeds both downloads.

## Controls

- Press **Enter** or **Start** on a controller to open the original menu. Battery saves persist in local storage for this browser profile and origin.
- The full opening plays at normal speed. Leave the title screen running to watch the four automatic demos. Sound starts automatically when the browser allows it. If blocked, click the game or press **M** to enable sound. Press **Enter** during a demo to return to the title.
- **X** confirms a menu choice or operates the shot meter. **Z** goes back or uses a power. Arrows move and aim. Use **Q / W** for the shoulder buttons. Open **Controls** for player two and the rest of the layout.

Open **Controls** and select **Keyboard** or **Gamepad**. Choose a binding in either player's column, then press its replacement. Assigning a key or button already in use swaps the two assignments. Press **Escape** to cancel. Changes are saved in this browser. **Restore Defaults** resets just the selected input type.

Two standard gamepads work without configuration. Press a button to wake each controller. The left stick aims, the right stick orbits and clicking the right stick resets the camera. The touch pad provides player-one buttons in portrait orientation.

On desktop, move the pointer near an edge or press **Tab** to reveal fullscreen toolbars. They hide automatically after a short idle period.

| Camera or player action | Default control |
| --- | --- |
| Orbit and tilt, including below the course | Drag on the course, right stick or numpad 4 / 6 / 8 / 2 |
| Survey the course while aiming | Hold A (SNES Y) and use the arrow keys. Release A to return. |
| Pan and keep the offset | Right-drag |
| Zoom | Wheel, pinch or − / + |
| Reset orbit, pan and zoom while keeping the selected projection | R, numpad 5 or right-stick click |
| Switch between Perspective (default) and Orthographic | C |
| Switch between Original Lighting (default) and Accurate Lighting | T |
| Toggle HD (on by default) | V |
| Toggle xBRZ Upscaling (on by default in HD) | E |
| Toggle Widescreen (on by default) | D |
| Pause the browser player | P |
| Mute or fullscreen | M or F |
| In-game Start and Select | Enter and Shift |

In HD, conveyor stripes and rotating floors move on every game tick. Their speed follows the cartridge’s original four-tick animation cycle. The original view retains the cartridge's animation frames.

The camera controls never alter the aim direction sent to the SNES.

## Rendering

The player starts in Perspective with Widescreen, HD, xBRZ and Original Lighting. The view controls below the game are available from the title screen, menus, courses and pause screen. Turning off Perspective, Accurate Lighting, HD and Widescreen resets the camera and displays the cartridge frame directly. Moving the camera resumes 3D rendering. Press **R** to return to the original frame with the switches still off.

The windowed player chooses the largest whole-number scale that fits in physical display pixels, accounting for browser zoom and system scaling. At 125% display scaling, for example, a 3× picture uses 768 × 672 physical pixels in 614.4 × 537.6 CSS pixels. If the available area is smaller than the native image, the player falls back to fractional scaling. Fullscreen hides the interface and fills the largest 16∶9 or 8∶7 rectangle on the display, using fractional scaling when needed. Press **F** or **Esc** to exit.

- **Perspective** makes distant objects shrink and nearby ones grow. When you pan, the camera moves across the course at a fixed height and pitch. In either projection the 3D camera checks whether the new cup and its opening animation fit in the current view. If the cup is out of frame or hidden by terrain, the camera travels to it and back.
- **Widescreen** uses a 398 × 224 frame, the nearest whole-pixel width to 16∶9. Courses show 71 extra columns on each side. Side portraits, star counters and the demo controller move to the wider edges. The status panel and shot controls stay centered. The background scales uniformly to fill the width, cropping the top and bottom. Menus and scorecards keep the original 8∶7 picture centered between black bars.
- **HD** renders the course at the display resolution of the game area without resizing the frame. Geometry uses 4× or 2× multisampling where supported. The shader smooths checker and mortar edges with 16 samples per edge pixel even on devices without multisampling. The checker squares meet at their corners in both lighting modes. With HD off, the game runs at 256 × 224 or 398 × 224 with the original inset on the light squares and no anti-aliasing.
- **xBRZ** can be turned off to keep crisp native pixels while retaining HD geometry and anti-aliasing. With xBRZ off, the renderer blends native pixels by screen coverage so thin details keep their width at fractional zoom levels. The player remembers this setting when HD is off. When enabled in HD, xBRZ 1.9 filters menus, scorecards, course sprites, effects, scenery and HUD art. It scales to 6× where the GPU texture limit permits. WebGL then uses area sampling when shrinking the image and Catmull-Rom cubic interpolation when magnifying it. `web/art.js` assembles sprite tiles before filtering so outlines continue across seams. Hand-built 3D materials bypass the filter. Circular shadows use pure black at 78% opacity on the ground and throughout spike pits. On vertical faces between course levels, opacity drops to 56%. Rail shadows retain their palette color at 72% opacity.
- `web/console.js` starts [Snes9x WASM](https://github.com/wasm-gaming/snes9x-wasm) 0.3.1. Memory views are specific to this build. Test their offsets before replacing it. See the [upstream Snes9x license](https://github.com/snes9xgit/snes9x/blob/master/LICENSE).
- The mixer compensates for the difference between the core’s nominal 32 kHz audio clock and its measured NTSC output rate. The browser schedules each stereo buffer at the sample immediately following the previous one. Video frames skipped during catch-up still contribute audio.
- With HD off, menus and scorecards use the core's exact RGBA output. HD and off-axis views render the course through both fades using the cartridge brightness level. At native resolution the home camera keeps the original hardware-composited sprites and HUD. HD and off-axis views use projected sprites and a separate scenery plane. The camera follows the game’s look-ahead with a weighted average of seven scroll samples, keeping fractional positions during jumps. During a warp, the 3D camera tracks the game’s pan to the destination while the physics position is still at the entrance.
- `web/terrain.js` reads course dimensions, heights and shapes. Each cell normally uses four triangles. The HD mesh cuts holes for the spike beds, sand, vents and conveyors. Exposed edges form cliffs. The home camera has a 30° elevation. The projection maps one cell to a 64 × 32 diamond.
- When the last enemy turns into the cup, HD cuts a circular shaft into that cell. The colored bands share the floor's surface and use the cartridge's four reveal stages and cycling palette. The near rim hides the falling player. The sprite fades toward black at the same depth from every angle and keeps 20% of its color until the game removes it.
- The 3D renderer records terrain depth and the plane of each visible surface. A sprite can overlap its supporting floor without clipping its feet. Higher terrain, walls and the cup still occlude it. The tree's root tiles keep their pixel outline and cast a separate circular ground shadow. In HD, player shadows follow ramps and recessed surfaces. Freezing a pool places shadows on the ice at the existing waterline.
- During the flip before a shot, the player's vertical draw offset determines the height above the ball's position. The sliding power bar uses the original HUD coordinates even while the spin panel covers part of it.
- HD keeps a round shadow under the visible player on warp panels. It disappears during the teleport effect and returns at the exit with the player. With HD off, the cartridge controls when the shadow appears.
- During the flight out of a completed hole, the camera follows the displayed scroll on the same tick as the departing star and its trail.
- HD water refracts the same equal-sized checks as the dry floor in time with the cartridge’s palette cycle. Original Lighting retains the cartridge’s colors for the bed and banks. Accurate Lighting shades a single pair of water colors using the same lights as the stone walls. The water switch changes one pixel per tile per tick. HD converts the number of visible pixels into a smooth 64-step fade. With HD off, the original pixel dissolve remains visible.
- `web/rails.js` builds raised green rails from the cell barriers and perimeter flags. Their shadows project straight down onto the course, including ramps. HD multisamples the rails and shadows along with the terrain. The native home view preserves the cartridge's rail pixels, including those on cliff faces. Moving the camera shows the 3D rails at either resolution. HD uses the cartridge’s four impact phases to expand a gold and white flash along the struck rail.
- `web/obstacles.js` builds HD artwork from the cartridge’s course cells. The starting diamond and its ring appear after the landing burst and dust, using the tee’s live sprite colors. Warp plates, triangular pointers, arrows and rotating pads lie flat. The rotating disc uses the checkerboard lighting and lines up exactly with the floor once per quarter turn. The other obstacles retain their palette colors in both lighting modes. WARP letters have raised white faces, dark sides and short shadows. Grass chevrons have a shallow two-tone green bevel. The lighter edge blends a quarter of the dark green into the grass color. Their white stripes align with the cartridge pixels in the home view. Vent bars and rims sit flush, one native pixel above the recessed bed. Trampoline fabric tapers into the corner ties. Each switch has a flush black base covering one checker and a face inset by one native pixel on every side, raised one pixel in the home view. Spike tips extend one native pixel above the rim of each recessed pit. Conveyors sit one native pixel below the floor in the home view. Sand has a shallower sloped edge. Green turf sits flush with the floor, with the chevrons raised slightly above it. Adjacent patches share a continuous bed. Grounded players and their shadows follow the lowered surface. During flight only the shadow drops. Trajectory dots and enemy shadows stay at course height. Sand, grass and water use procedural patterns. The renderer reads the game’s palette and video memory for animation and switch states. With HD off, the renderer uses the original tile artwork.
- `web/shaders.js` creates the checker pattern from world coordinates, including the inset on the light squares. Accurate Lighting uses one base pair across all slopes. It adds 5 to the dark checker channels and subtracts 9 from the light ones in the live 8-bit flat palette, then lights both in linear RGB. A shared directional key, grazing fills and ambient light were fitted against the original slope colors. Brighter base colors respond more gently to changes in light, and highlights roll off near white. Tests check both checker colors across 26 neighboring normal pairs and verify that changing the cartridge slope colors has no effect.
- Original Lighting uses each triangle’s world-space normal to select the original dark and light checker colors. Shading changes along mesh edges. The +U,−V slope is edge-on at the original camera angle and has no visible source pixels, so it shares the +U,+V palette pair. Both modes update colors from CGRAM every frame, including during day/night changes and the hole-in-one animation.
- `web/sprites.js` reads the draw queue, object registry and shot samples. The renderer matches each draw list to the sprite graphics on display. During a rebuild it retains the last complete list, including when the queue clears before the aiming flag changes. Standing players use the cartridge's eight facing directions relative to camera yaw, preserving their animation phase. Rolling and special animations use the game's current artwork. Flying enemies use the task’s current draw height above their registry position, including during takeoff. HD separates shadow pieces from the sprite artwork. The shader draws anti-aliased circles directly on the ground for both players, enemies, stars, aiming dots and landing pins. Shadows project straight down onto the individual spike faces, inner walls and bed. In HD, `web/markers.js` draws two-tone trajectory dots, tapered landing pins and faceted stars. Dots and their shadows interpolate between predicted shot samples on each game tick. Stars spin in world space using the direction and speed of each enemy task. Recovery tomatoes rise over the enemy that awarded them. It measures distance in 3D so a shadow on a ramp is circular when viewed perpendicular to the surface and follows the fold where two faces meet. The native tee and cup pieces project onto the ground. The native overlay keeps score and meter information readable.
- Cliff walls use a continuous grid of stone blocks in world space. The mesh defines the rim where the checker ends. Original Lighting reads the two visible stone and mortar shades from the current palette. For the hidden sides, +V shares the −V shade and −U is one palette step brighter, using the difference between −V and +U. Accurate Lighting uses the same lights as the water.
- A stone underside closes each occupied cell at the foot of the walls, leaving gaps between islands open. Original Lighting places it half a shade below the darker wall. Accurate Lighting uses ambient light underneath.
- The renderer reads active tasks for moving and bobbing Gordos, storm clouds, lightning, and trees that are breaking apart. HD interpolates the Gordo's lift and shadow radius between animation steps. A nearby wall occludes an upright sprite when its pivot is on the far side. The cup and its sinking animation keep their own depth rules.
- The original view does not provide a world position for every effect. The renderer estimates some particle origins from the player's recent path. Effects, decals and occlusion at steep angles can differ. A ROM running under emulation is subject to the core's accuracy limits.

The course and sprite formats were informed by the [USA collision plane notes](https://github.com/alondero/kirbysdreamcourse-recomp/blob/main/docs/course-planes.md), [projection and orbit research](https://github.com/alondero/kirbysdreamcourse-recomp/blob/main/docs/orbit-camera.md), [sprite queue description](https://github.com/alondero/kirbysdreamcourse-recomp/blob/main/docs/sprite-emission-contract.md) and [TASLabo memory tables](https://wikiwiki.jp/taslabo/KirbysDreamCourseTricks). The first-hole test input timings follow the [menu replay](https://github.com/alondero/kirbysdreamcourse-recomp/blob/main/scenarios/menu-to-hole.json). The first-hole replay uses the [published shot strategy](https://gamefaqs.gamespot.com/snes/588427-kirbys-dream-course/faqs/34683).

## Checks

Keep the US cartridge in the project directory for testing. Set `GRUMP_ROM`, `KIRBY_BOWL_ROM` or `KDC_EU_ROM` to local file paths to enable the corresponding optional browser tests. Run `npm test` with Chrome, Edge or Playwright Chromium installed. Set `CHROME` to a browser executable if needed. The tests exercise the actual WebGL shaders, compare native-resolution pixels, check the memory views against emulator snapshots, and compare WRAM at checkpoints against a second uninterrupted replay. They cover the regular menus, course fades, a hole-in-one, a two-player sun/moon switch and the scorecard. Replays also check a long warp, overlapping trajectory markers, landing pins and a tomato pickup on Demo 9. A Demo 9 check compares native obstacle pixels, checks the HD tee, warp artwork and spike pit, and follows all ten rotation frames. A separate replay checks flying enemies and their shadows during takeoff and outside the native viewport. The fly-shot replay checks camera smoothness and grounded player shadows. A WebGL test measures the shadow silhouette on a ramp and across its lower edge. The two-player fixture selects Whispy Woods 8 before loading, then shoots with normal gamepad inputs.

Run `npm run test:maps` for a separate geometry check of 212 cartridge layouts. This restores an isolated pre-load snapshot for each map and changes the test instance's course and hole selector. It checks the loaded map, mesh, recess depths and sprite placement with an empty native draw queue.

Run `npm run test:replays` for a longer simulation check. It follows the four unattended title sequences, all 20 selectable demos, the first hole through the scorecard and next tee, and a two-player match with a day/night switch. It checks camera coordinates, cup heights and sprite data as the camera turns. The browser suite separately checks rendered pixels for wall occlusion, ramp shadows, lighting and transitions. These checks sample game states and camera angles. They do not exhaust every possible shot. All test scripts stay outside the browser's served files.


