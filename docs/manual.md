# keyhtml manual

The [README](../README.md) says what keyhtml is and how to install and run it. This page has the rest:
editing, presenting, importing hand-written decks, the file format and the layout of the repository.

## Editing

| Toolbar | |
|---|---|
| **Add Slide ▾** | layouts: Title, Title Only, Title & Bullets, Two Column, Full-Bleed Image, Title & Credit, Section, Quote, Blank |
| **Text** | new text box (also the `T` key) — double-click any text to edit it |
| **Shape ▾** | rectangles, ellipses, polygons, arrows, lines, curves, and a ready-made Fade (see Gradient fills); shapes can hold text |
| **Media ▾** | image / PDF / movie from a file picker or a path. Or **drag files onto the slide**, or **paste** a screenshot |
| **Equation** | LaTeX equation block (MathJax, display mode) |
| **Code** | code block with syntax highlighting: paste the code, pick the language (or auto-detect) and a dark or light theme. Double-click to edit; drag a corner to scale |
| **Table** | 3×3 table inside a text box (+/- rows and columns in the inspector) |
| **HTML** | an arbitrary HTML block (iframes, custom markup) |
| **Play** | saves and opens the deck in a new tab at the current slide |
| **Rehearse** | saves and opens the slides and the presenter view in two separate windows (see Presenting) |

The inspector (right) has three tabs: **Format** (properties of the selection, or the slide background
when nothing is selected), **Animate** (build order and effect; slide transitions) and **Document**
(title, slide size, theme presets incl. Dark, fonts, LaTeX macros, custom CSS/JS, export).

`File ▸ Settings` holds the editor's own preferences: appearance (light, dark or match the system),
autosave, and the live preview of scripted blocks. They are stored in the browser, not in the deck.

Shortcuts (also under `File ▸ Keyboard Shortcuts`, `⌘/`): `⌘S` save · `⌘Z/⇧⌘Z` undo/redo · `⌘D` duplicate
· `⌘C ⌘X ⌘V` · `⌫` delete · arrows nudge (`⇧` ×10) · `⌘] ⌘[` reorder · `⌘L` lock · `⌘G/⇧⌘G` group/ungroup ·
`⌘K` crop image · `⇧⌘N` new slide · `⌘= ⌘- ⌘0` zoom (or pinch on a trackpad, `⌘`-scroll with a mouse) · `⌥-drag` duplicate · `⇧-drag` constrain ·
`Esc` stop editing / step out of a group · `⌘⏎` finish editing. After a click in the slide navigator,
`⌘C ⌘X ⌘V` copy, cut and paste whole slides (pasted after the selected slide; also between decks).

With three or more objects selected, right-click ▸ Distribute Horizontally / Vertically (also in the
inspector's Arrange section) spaces them evenly between the outermost two, allowing for their sizes.

Objects may lie partly or wholly off the slide: the editor shows them dimmed on the pasteboard around
it (zoom out with `⌘-` to see more of it), where they can be selected and dragged as usual. Playing the
deck clips them at the slide's edge. This is how an image larger than the slide is positioned, and where
objects wait before a Magic Move brings them in.

### Groups

Select two or more objects and press `⌘G` (or right-click ▸ Group). A group moves, rotates, resizes,
builds and locks as one object; resizing scales everything inside, including text sizes when the
aspect ratio is kept. Double-click a group to select the object under the cursor inside it (then
double-click again to edit text, drag it, or crop it); `Esc` steps back out to the group. Groups nest.
`⇧⌘G` ungroups; a group whose children are deleted down to one dissolves by itself.

### Layers

The bottom of the Format tab lists the slide's objects, front on top. Click a row to select the object
(shift-click adds to the selection); drag rows up or down to restack. Build order and locks show at the
right of each row.

### Masking images and removing backgrounds

Put a shape over an image, select both, and press **Mask image with shape** (Format tab): the image is cut
to the shape's outline, which then follows the image when it is moved or resized, and the shape is removed.
Ellipses, rectangles (rounded too) and the polygon shapes work; both objects must be unrotated while
masking. **Remove mask** on the image undoes it.

**Backdrop ▸ Remove** (Format ▸ Image) makes the image's background transparent: starting from the edges,
everything within the given tolerance of the edge color is cleared, and the result is saved as a new PNG
beside the deck's other assets. Raise the tolerance if a halo remains, lower it if the subject is eaten
into; undo restores the original.

### Cropping images

Double-click an image (or press `⌘K` / `⏎`, or use Format ▸ Crop…) to edit its mask the way Keynote
does: the whole image shows as a ghost, the box is the visible window. Drag the image to pan it, drag
the handles to change the window (they snap to the image's edges), use the slider to scale the image,
`Reset` to show the whole image again, `Done`/`⏎`/`Esc` to finish. Once cropped, resizing the box
scales the crop with it. Works for PDF-derived figures too.

### Text and LaTeX

While editing text, formatting in the inspector applies to the selection (bold, italic, size, color,
lists, super/subscript, alignment, links). With the box selected (not editing), it applies to the whole box.
`Link` (⌘K) hyperlinks the selected text; `#3` jumps to slide 3, anything else opens in a new tab when played.
Color swatches open a grid of 20 presets (the dark-deck palette first: white, greys, black, then yellow
for emphasis and the accent colors); `Custom…` opens the system color picker, whose picks land on the text that was selected when
it opened, even after you click elsewhere. **Highlight** (shown while editing) paints the background
behind the selected text; `None` clears it.
Inline math: `$\sigma_A = 1/\sqrt{s^T C^{-1} s}$` renders when you leave the box; double-click to see
the source again. `$$ … $$` makes a centered display equation inside the text flow. The **Equation**
button makes a resizable standalone equation. Macros for the whole deck go in `Document ▸ LaTeX`.

### New-deck defaults

A new deck is 1920×1080, white Arial on black, with yellow (`#fae232`) as the accent and grey (`#a9a9a9`)
for credits; bullets take the text color. Titles are bold, centered, 64 px and 40 px from the top; text
keeps 50 px from the slide edges. `Document ▸ Theme` switches to Light, Slate or Warm. Existing decks keep
their look.

New objects take their look from the slide they are put on: a shape is filled with the slide's background
color and has no border (a cover-up or backing panel; give it another Fill as needed), lines and curves are
2 px in the deck's text color, a shadow is a white glow on a dark slide and a soft black shadow on a light
one, and a movie is muted and starts with its slide.

### Gradient fills

A shape's or text box's **Fill** is a solid color (with an opacity), a **Gradient** or a **Radial
gradient**. A gradient has two colors, each with its own opacity, and a direction (the arrows, or any
angle). `Shape ▸ Fade` inserts the usual one, a full-width bar that runs from 84% black to clear: put
the image behind it and the text in front (Arrange ▸ Order). The **Full-Bleed Image** layout comes with
a fade along the top and one along the bottom; drop the image on the slide and send it to the back.

### Lines, curves and line ends

A line's or curve's **Arrows** setting says which ends carry a mark (none, end, start, both) and **Ends**
says what the mark is: arrowheads, open arrows, bars (a scale bar or an error bar: a line with bars at
both ends) or dots. **Dash** makes the stroke dashed or dotted.

`Shape ▸ Curve` and `Curved arrow` insert a freeform shape: an outline with its own fill, stroke, ends and
dash (Format ▸ Freeform). Resizing stretches the outline while the stroke and the end marks keep their
size; ⇧-drag keeps the proportions. The outline itself is not editable in the editor: it is the `data-d`
attribute in the file (see File format), which is also how imported Keynote curves and freeform shapes
arrive.

### PDFs

A dropped PDF is copied to `<deck>_assets/` and page 1 is converted to `name.p1.svg`. The image's
inspector has a page stepper; each page is converted on demand. Text in the PDF becomes outlines, so the
SVG is self-contained. Raster images embedded in the PDF stay raster.

### Builds, transitions, notes

Select objects, open **Animate**, set an order (1, 2, 3…) — the object appears on the n-th click.
**Build out** makes it disappear again on a later click (or, with order 0, removes an object that was there
from the start). **Timed** gives seconds after that click (or after the slide appears) at which the
object fades in and disappears again, to step through pictures while a movie plays. A movie's **Play at**
click (Format tab) starts a visible movie on that click; its **Start** and **End** sliders trim the movie to
the part that should play. Effects:
appear (the default), fade, rise, pop, slide. Transitions (fade, push, zoom, Magic Move) per deck or per slide;
a slide's transition plays on the way into it. Presenter notes
are typed in the pane under the canvas and shown in the presenter window (`n` while presenting).

**Move / Resize** (Animate tab) makes an object glide by X, Y pixels, grow or shrink to a percentage of
its size and turn by an angle, over the given seconds, after an optional delay. It runs when the object
appears, or on the click given in **At click**. An object can carry several such moves, each on its own
click and each starting where the one before ended; the inspector edits the first, further ones are
added in the file (`data-motion`, see File format). Stepping back returns the object to where it was.

### Magic Move

With a slide's transition set to **Magic Move**, objects that are on both the previous slide and this one
move, resize, rotate and change opacity into their new state, while everything else cross-fades. Going
back plays it in reverse. The duration (1.5 s unless changed) is set next to the transition.

Which objects count as the same is decided by links:

- Duplicating a slide links every object to its copy; so does copying an object and pasting it on another
  slide. The usual way to make a Magic Move is therefore: duplicate the slide, rearrange the copy, set
  the copy's transition to Magic Move.
- To link two objects by hand, select one, open **Animate ▸ Magic Move** and pick its counterpart in
  **Previous** or **Next** (the objects of the neighbouring slide, in stacking order). `Automatic`
  removes the link.
- Objects without a link are still paired when they show the same image, movie, equation or text.
- **Exclude this object** keeps an object out: it cross-fades.

Only top-level objects take part (a group moves as one), and objects hidden by a build are left alone.
A linked object takes its new color and content at once; only its geometry and opacity are animated.

## Presenting

A movie's **Poster** slider (Format tab) picks the frame it shows until it plays; playback begins at
**Start at**. The slide list shows that frame too. While the pointer is over a movie, a bar with play/pause and a scrubber appears along its bottom edge
(also when the movie lies under other objects). A movie set to autoplay with sound is started muted if
the browser refuses sound before the first key or click.

Open the `.html`. Keys: `→ ↓ space PgDn` next · `← ↑ PgUp` previous · `Home/End` · digits + `⏎` jump ·
`f` fullscreen · `o` overview · `Esc` back to the editor at the current slide when the deck was opened
from it (Play, Rehearse), else the overview · `b` black · `n` presenter window (current, next, notes, timer) ·
`?` help. `talk.html#7` opens slide 7. Movies with *Autoplay* start when their slide (or build step) appears.

`talk.html?print` (`File ▸ Print / Save as PDF…`) lays the deck out for the browser's Print → Save as PDF,
each page the size of a slide. A slide makes one page per build: with two reveals it makes three pages,
the slide as it arrives and then one page per click. A timed change and a finished move are pages of
their own; a click that only starts a movie is not. A movie prints as a still of its poster frame.
Slides that are skipped when presenting are printed too.

**Rehearse** (toolbar, or `File ▸ Rehearse from Start`) shows the slides and the presenter view (notes,
next slide, timer) in two ordinary windows instead of going fullscreen, for example to share only the
slides window in a video call while reading the notes in the other. Keys work in either window, the
editor stays usable, and pressing Rehearse again reloads both windows with the saved deck at the current
slide. Closing the slides window closes the presenter window. The browser counts the second window as a
pop-up: until pop-ups are allowed for the editor's address (the icon in the address bar of the slides
window), it opens on the first key or click in the slides window. Without the editor,
`talk.html?rehearse` does the same.

## Desktop app

keyhtml also comes as a macOS app: the same editor and the same server, in windows of their own, with
nothing to install besides the app (it carries its own Python, PyMuPDF and Pillow). Decks are the same
`.html` files; the browser version and the app can be used on the same deck in turn.

What differs from the browser version:

- **Files.** `File ▸ New…`, `Open…` and `Open Recent`, with the system's panels: decks can be anywhere
  on the disk. Each deck has its own window. Drag an `.html` file onto the Dock icon, or use
  `Open With ▸ keyhtml` in the Finder. Closing a window saves the deck (or asks, with autosave off).
- **Open through SSH…** (File menu, and the welcome window) edits a deck that lives on another machine:
  give it as `user@host:/path/to/deck.html` (a path without the leading `/`, or with `~/`, is relative
  to the home directory there). The app keeps a working copy on this Mac, under its own
  `Application Support/keyhtml/ssh/` folder, and keeps the two in step with `rsync` over `ssh`: every
  save is sent within a couple of seconds, with new pictures and movies, and again when the window
  closes; every half minute the app looks for changes made over there (a script, an AI assistant) and
  the editor merges them as it does any outside change. If both sides changed between two looks, the
  remote version wins and this Mac's is kept beside the working copy as `deck.conflict-<time>.html`.
  With the connection down, editing goes on in the working copy and is sent when it is back, or the
  next time the deck is opened through SSH. Such decks are listed among the recent ones as
  `user@host:/path`. It needs `rsync` on both machines and an `ssh` login that asks nothing (keys, the
  agent, `~/.ssh/config`: a password prompt cannot be answered). Nothing is ever deleted on the other
  machine; `.bak` files stay on this Mac.
- **Menu bar.** The File menu and the insert, arrange and play commands are in the menu bar, with the
  shortcuts of the editor.
- **Play** opens the slides fullscreen in a window of the app, with no browser permission to grant.
  With a second display the slides go to the external display and the presenter view to the built-in
  one. `Esc` returns to the editor at the slide that was showing. **Rehearse** works as in the browser.
- **Export to PDF…** writes that print layout as a PDF: one page per build of each slide, at the
  slide's size.
- **Import PowerPoint…** runs `keyhtml import` (see below) from a file panel, with the PDF export if
  there is one. Transcoding movies still needs `ffmpeg` on the PATH.
- `File ▸ Open in Browser` shows the deck in the default browser, as the audience of a shared file would
  see it.

The app's server listens on `127.0.0.1` only and answers only the app: each request carries a token
made at launch. The editor's settings are kept by the app, apart from those of the browser version.

### Building the app

Needs Node ≥ 22 and [uv](https://docs.astral.sh/uv/).

```bash
cd desktop
npm install
npm start -- ../examples/demo.html   # run from the sources, with the python3 on the PATH (or KEYHTML_PYTHON)
npm test                             # smoke test: the real app, windows hidden
npm run dist                         # dist/keyhtml-<version>-arm64.dmg (npm run pack: only dist/mac-arm64/keyhtml.app)
```

`npm start` uses the editor in `keyhtml/static` directly, so editing works as for the browser version:
change a file, then `View ▸ Reload`. The packaged app holds a copy, made by `npm run dist`.

### Releasing the desktop app

Without a Developer ID certificate the build is signed ad hoc: it runs on the Mac that built it, and on
another Mac only after `System Settings ▸ Privacy & Security ▸ Open Anyway`. For a download that opens
without that step the app must be signed and notarized, which needs the Apple Developer Program:

1. In Xcode (`Settings ▸ Accounts ▸ Manage Certificates`) or at developer.apple.com, create a
   **Developer ID Application** certificate. With it in the keychain, `npm run dist` signs the app.
2. At App Store Connect (`Users and Access ▸ Integrations ▸ Team Keys`) create an API key with the
   Developer role and download `AuthKey_<id>.p8`. With `APPLE_API_KEY` (the path of that file),
   `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` set, `npm run dist` also notarizes and staples.
3. For releases built by GitHub (`.github/workflows/desktop.yml`), export the certificate from Keychain
   Access as a `.p12` and add the repository secrets `MAC_CERTIFICATE_P12` (`base64 -i cert.p12`),
   `MAC_CERTIFICATE_PASSWORD`, `APPLE_API_KEY_P8` (the contents of the `.p8`), `APPLE_API_KEY_ID` and
   `APPLE_API_ISSUER`. Pushing a tag `v<version>` then builds, tests, signs and notarizes the app and
   attaches the `.dmg` to a draft release.

The version is `__version__` in `keyhtml/__init__.py`; `desktop/package.json` must say the same (the
build checks). The app includes PyMuPDF, which is under the AGPL: the notice shipped in the app
(`THIRD-PARTY.txt`) points to its source and to this repository.

## iPhone and iPad app

`mobile/` is keyhtml for the iPhone and the iPad: it lists the decks of the folders you give it, shows
them, and opens the same editor on them. Decks stay the files they are, where they are: a deck in
Dropbox that is corrected on the phone is the file the Mac sees a moment later.

- **Folders.** `Add a Folder…` opens the Files panel: choose the folder that holds your talks, in
  Dropbox, iCloud Drive or on the device. The app lists the `.html` decks in it and up to four levels
  below, newest first, and remembers the folder. Dropbox shows in that panel once the Dropbox app is
  installed and switched on under `Browse ▸ ⋯ ▸ Edit`. A deck that is still in the cloud is fetched when
  it is opened, with the pictures of the slides as they are shown.
- **On My iPhone ▸ keyhtml** is the app's own folder; the example deck is put there on first launch.
  It shows in the Files app, so a folder of talks can also be copied into it there (and back out).
- **A single file.** `Open a File…`, or `Open in keyhtml` from the share sheet of Files or Dropbox,
  opens one deck without its folder. iOS then gives the app that file only: text and shapes show, the
  pictures and movies in `<deck>_assets/` do not, and none can be added. A standalone export
  (`File ▸ Export Standalone HTML`) holds everything and shows whole. This is the way to open a deck when a
  storage provider does not offer whole folders in the Files panel.
- **Showing.** Upright, the slide is at the top with the presenter notes below it; the arrows step
  through builds and slides, and the counter opens the overview. On its side the slide fills the
  screen: tap the right or left part, or swipe, and tap the top edge for the buttons. Screen mirroring
  (AirPlay or a cable) shows what the phone shows; there is no separate presenter view.
- **Editing.** `Edit` opens the editor on the deck, laid out for a narrow screen and for fingers (see
  below). It saves as on a computer, and once more when the app goes to the background. `Decks` (top
  left) saves and returns to the slide that was being edited; `Play` shows the deck from that slide.
- **Sharing.** `⋯ ▸ Share` hands a standalone copy of the deck, pictures included, to the share sheet
  (AirDrop, Mail, Messages).

The editor on a phone (it is the same in a browser window narrower than 700 px, or on any touch screen):

- One row of tools at the top, scrolling sideways; `Decks`, Play and Save stay in place. Upright, the
  slide list is a narrow strip on the left and the Format, Animate, Document and Notes tabs are a panel
  below the slide, which the chevron folds away. On its side, the slide has the screen and a button at
  the right end of the tools brings the panel in from the right.
- A tap selects; a drag with one finger moves or resizes; a double tap edits text (`Done` ends it); a
  long press opens the menu of the object or the slide. Two fingers zoom and pan the slide; `Fit`, or a
  double tap beside the slide, shows all of it again.
- In the slide list a long press followed by a drag moves a slide. Layers cannot be dragged by finger
  yet: use the order buttons under Arrange.
- An iPad gets the regular layout, with the same touch gestures.

What the app does not do: a PDF dropped on a slide becomes a picture of the page (about 2400 pixels
across) instead of an SVG, and stays linked to the PDF, so opening the deck on a computer
and choosing the page again makes it vector; there is no PDF export, no PowerPoint import and no SSH.
Instead of a `.bak` beside the deck, the last eight saved versions of each deck are kept inside the app,
so that nothing extra lands in Dropbox. If the same deck is changed on two devices before Dropbox has
carried one change to the other, Dropbox keeps both as it does for any file (a "conflicted copy").

The app is a WKWebView around the editor and the player in `keyhtml/static`, which are copied into the
app when it is built. `mobile/Keyhtml/Server/Server.swift` answers the editor's `/api/*` and `/files/*`
requests in place of `server.py`, on an address of its own (`khapp://local`) that never touches the
network. Folders outside the app are reached through the security-scoped bookmarks iOS hands out for
what was chosen in the Files panel, and read and written through file coordination, which is what makes
a provider such as Dropbox fetch and send them.

### Building the iPhone app

Needs Xcode ≥ 16 and, to change the project, [XcodeGen](https://github.com/yonaskolb/XcodeGen)
(`brew install xcodegen`): `mobile/project.yml` is the source of `mobile/Keyhtml.xcodeproj`, which is
kept in git. After adding or removing a source file, run `xcodegen generate` in `mobile/`.

```bash
cd mobile
open Keyhtml.xcodeproj               # then Run, on a simulator or on a phone
xcodebuild test -project Keyhtml.xcodeproj -scheme Keyhtml \
  -destination 'platform=iOS Simulator,name=iPhone 17' CODE_SIGNING_ALLOWED=NO
```

The tests are `KeyhtmlTests` (the server in Swift, and the editor and player in a web view against
it) and `KeyhtmlUITests` (the app itself: the example deck, a folder chosen in the Files panel, a deck
edited by touch). The editor is the copy made at build time: after changing `keyhtml/static`, build
again. With the phone on a cable, Safari's `Develop` menu inspects the app's pages in a debug build.

## TestFlight

Both apps go to TestFlight, the Mac app and the iPhone app as one app in App Store Connect (they share
the identifier `io.github.lgbouma.keyhtml`), so TestFlight offers each device its own build.

Once, before the first upload:

1. Xcode is signed in to the Apple Developer account of the team (`Settings ▸ Accounts`). The team is
   `DEVELOPMENT_TEAM` in `mobile/project.yml`; both scripts read it from there.
2. At [App Store Connect](https://appstoreconnect.apple.com) `Apps ▸ + ▸ New App`: platforms **iOS** and
   **macOS**, bundle ID `io.github.lgbouma.keyhtml`, any name and SKU. Without this record an upload
   ends with "Error Downloading App Information".

Then, for each build:

```bash
mobile/tools/testflight.sh             # iPhone and iPad: archive, sign, upload
desktop/scripts/testflight.sh          # Mac: assemble the sandboxed app, sign, upload
```

The Mac build that goes to TestFlight is not the one `npm run dist` makes: TestFlight and the Mac App
Store take only apps that run in the App Sandbox. `desktop/scripts/build-mas.sh` assembles that flavour
from Electron's own "mas" build, with shell tools only (it needs uv, and no Node), and
`desktop/scripts/testflight.sh` wraps it in an Xcode archive for Xcode to sign and send. What differs in
it: the first time a presentation in a new folder is opened, the app asks for that folder (or one above
it, such as the folder of all talks) and remembers it, because the sandbox gives an app only what was
chosen in a panel, and a deck needs its `_assets` folder and its `.bak`; `Open through SSH…` and
`Insert File from Path…` are not offered; `ffmpeg` cannot be run, so a PowerPoint import copies movies
unchanged. It is for Apple silicon and macOS 13 or later. Its settings live in the app's container
(`~/Library/Containers/io.github.lgbouma.keyhtml`), apart from those of the ordinary build.

Either takes `--archive` to stop before the upload and leave the archive (its path is printed) for
Xcode's Organizer. The version is `__version__` in `keyhtml/__init__.py`; the build number is the time
(`YYYYMMDDHHMM`), so every upload is newer than the last. Signing is Xcode's automatic signing: the
distribution certificates and profiles are made and kept by Apple, nothing is stored in this
repository. A build shows in TestFlight some minutes after the upload, when Apple has processed it;
testers outside the team need a first review by Apple.

## Importing Keynote and PowerPoint decks

```
keyhtml import talk.pptx --pdf talk.pdf
```

writes `talk.html` and `talk_assets/` next to the `.pptx` and opens the result in the editor, which draws
the lines, curves and equations and saves the deck with the player embedded. For a Keynote deck, export
it twice (`File ▸ Export To ▸ PowerPoint` and `▸ PDF`, one page per slide, hidden slides left out) and
pass both: the PDF recovers what the PowerPoint export loses, namely highlighted text, the position of
labels, and the frame an animated GIF rests on. Without `--pdf` the import still works, less exactly.
`-o other.html` chooses the output, `--force` overwrites an existing one, `--no-browser` only converts.

Converted: text with its runs, lists, sub- and superscripts and equations (to LaTeX), shapes, lines with
their ends, freeform outlines, gradient and image fills, shadows, pictures with crops and shape masks,
tables, movies, builds (by object or by paragraph, timed ones, build-outs), moves along a straight path,
Magic Move transitions with their object links, hidden slides and presenter notes. Movies the browser
cannot play (anything but H.264, VP8/9 or AV1) are transcoded, and large animated GIFs become looping
movies; both need `ffmpeg` on the PATH. The import itself needs Pillow (`pip install "keyhtml[import]"`).

What the export does not carry, and so the import cannot know: whether a movie loops (`--loop 1,7` names
the slides whose movies should) and whether a movie that starts on a click should rather start with its
slide (`--autoplay 4`); vector figures (a PDF placed in Keynote arrives as a bitmap at about twice the
slide's resolution: drop the original PDF on the slide to get vectors back); image adjustments; and
build effects other than appearing, which become a plain appear.

## Importing existing HTML decks

Open any `.html` file with `keyhtml file.html`. If it is not a keyhtml deck, every leaf `<section>`
(or `.slide`) becomes a slide holding one full-slide HTML block, `<aside>` elements become notes,
`vh`/`vw` units are converted to pixels of the 1920×1080 slide, `<style>`s become the deck's custom CSS
(scoped under `.kh-deck` so they cannot restyle the editor), inline scripts become the deck's custom JS
and `<script src>` tags are kept as external scripts. Double-click a block to edit its text in place, or
add keyhtml objects on top. Save under a new name to keep the original.

Custom JS runs only when presenting, so a block whose figures are drawn by script (a `<canvas>` demo, a
`data-demo` section) would be blank in the editor. Instead, the editor shows a **live preview** of such
blocks: the deck is rendered by the real player, scripts included, in an isolated frame laid over the
block, so you see what Play will show. The block is marked with a dashed outline and a *Live preview ·
scripted HTML block* badge: the picture is not editable, edit the HTML source or the custom JS instead.
Double-clicking still edits the block's text in place (the preview pauses while you type). Auto-detection
picks blocks containing a canvas, a `data-demo` attribute or a script when the deck has custom JS; the
block's inspector (`Preview: Auto / Always / Never`) overrides it, and `File ▸ Settings` turns the
feature off altogether. The player exposes hooks so interactive demos keep working:

```js
document.addEventListener('kh:ready', e => { /* e.detail.slides */ });
document.addEventListener('kh:slide', e => { /* e.detail.index, .step, .slide (the <section>), .keep (same slide, build step) */ });
document.addEventListener('kh:next',  e => { if (myDemoHandledIt()) e.preventDefault(); }); // also kh:prev
window.khPlayer.current()  // {index, step, slide};  khPlayer.show(i), .next(), .prev()
```

Decks with their own keyboard navigation: the player stops handled key events from reaching later
listeners, so replace the old navigation block with a few lines using the hooks above (see
`examples/legacy-nav-shim.js`).

## File format (for hand editing)

```html
<div class="kh-deck" data-width="1920" data-height="1080" data-transition="fade" style="--kh-bg:#fff; --kh-color:#1d1d1f; …">
  <section class="kh-slide" style="background:#000">
    <div class="kh-el kh-text kh-heading" style="left:110px; top:70px; width:1700px; height:auto; font-size:72px"><div class="kh-body">Title</div></div>
    <div class="kh-el kh-image" style="left:…"><img src="talk_assets/fig.p1.svg" data-pdf="talk_assets/fig.pdf" data-page="1" data-pages="3"></div>
    <div class="kh-el kh-video" style="…"><video src="talk_assets/movie.mp4" controls data-autoplay="1"></video></div>
    <div class="kh-el kh-math" data-tex="E=mc^2" data-fs="60" style="…"><svg …></svg></div>
    <div class="kh-el kh-shape kh-shape-rect" data-build="1" style="background:#4a90d9; …"><div class="kh-body">text in a shape</div></div>
    <div class="kh-el kh-image kh-cropped" style="…"><img src="photo.png" style="left:-25%; top:0%; width:150%; height:150%"></div>
    <div class="kh-el kh-group" style="left:100px; top:100px; width:600px; height:400px; transform:rotate(10deg)">
      <div class="kh-el kh-text" style="left:0; top:0; …">children are positioned relative to the group box</div>
      …
    </div>
    <aside class="kh-notes">presenter notes</aside>
  </section>
</div>
```

Element types: `kh-text`, `kh-image`, `kh-video`, `kh-shape` (+ `kh-shape-rect|ellipse|triangle|…|line|path`),
`kh-math`, `kh-html`, `kh-group` (children are `kh-el`s with geometry relative to the group box; nestable).
A freeform shape (`kh-shape-path`) keeps its outline in `data-d` (SVG path commands `M L C Q Z` in absolute
coordinates) with the size of that coordinate space in `data-vb="width height"`, plus `data-path-fill`,
`data-stroke`, `data-stroke-width`, `data-dash`, `data-arrow` and `data-flip="h|v|hv"`; the editor draws
the `<svg>` from these, as it does for lines, so a hand-written line or path needs no `<svg>` inside.
Geometry is inline CSS in slide pixels; rotation is `transform: rotate(…)`. A cropped image has class
`kh-cropped` and its `<img>` positioned in percent of the box, so the crop survives resizing.
Movies: `data-autoplay`, `data-start` (seconds), `data-poster` (the frame shown before playing, seconds),
`data-end` (seconds: where it stops, or loops back to its start), `data-play-step`. An image's shape mask is an inline `clip-path` on its box. Per-element attributes: `data-build`, `data-build-out`, `data-build-effect`, `data-at` / `data-until`
(seconds after the build step at which the object appears / disappears), `data-motion="dx|dy|scale|duration|delay|rotate|step"`
(an automatic move, resize and turn, in px, seconds and degrees; several moves separated by `;` follow one
another, each on its own click; `data-motion-step` is the click of the first), on lines and paths
`data-arrow="none|end|start|both"` and `data-cap="open|bar|dot"` (the end marks; `data-cap-start` /
`data-cap-end` set one end only), `data-locked`, `data-lock-aspect`; `data-link`
(Magic Move: objects sharing an id on neighbouring slides are the same object; `none` excludes one);
`data-fill="linear|angle|#color1|alpha1|#color2|alpha2"` (or `radial|…`) records a gradient whose CSS is
in `background`; on `kh-html` blocks, `data-live="1|0"` forces the editor's live preview on or off.
Per-slide: `data-transition` (`none|fade|push|zoom|magic`), `data-transition-duration` (seconds, Magic
Move), `data-skip`. The `<head>` carries the deck CSS, the player CSS/JS, your
custom CSS (`#kh-custom-css`), LaTeX macros (`#kh-macros`) and custom JS (`#kh-custom-js`), all of
which keyhtml rewrites on save.

## Layout of this repository

```
keyhtml/__main__.py     CLI
keyhtml/server.py       local HTTP server + file/asset API
keyhtml/pdfconvert.py   PDF → SVG backends
keyhtml/pptximport.py   keyhtml import: PowerPoint / Keynote export → keyhtml deck
keyhtml/static/         editor (editor.html, editor.css, js/*; js/preview.js is the live preview of
                        scripted HTML blocks) and the runtime embedded in decks
                        (deck.css, player.css, player.js); vendor/mathjax and
                        vendor/highlight (highlight.js 11.11.1, BSD-3-Clause; editor only)
                        js/desktop.js: what the editor does differently inside the desktop app
                        js/mobile.js: touch input, the layout for narrow screens, and what the editor
                        does differently inside the iPhone app
desktop/                the desktop app, an Electron shell: main.js (starts the server, windows, menu bar,
                        play), remote.js (decks through ssh), preload.js (bridge to js/desktop.js),
                        scripts/ (bundled Python, build, icon; build-mas.sh and testflight.sh: the sandboxed
                        build for TestFlight),
                        test/ (npm test)
mobile/                 the iPhone and iPad app (Swift): project.yml (XcodeGen), Keyhtml/Server (server.py's
                        API in Swift, and the address the web views load from), Keyhtml/Deck (the web views
                        and the bridge to js/mobile.js), Keyhtml/App and Views (folders, the deck list, the
                        player screen), tools/testflight.sh
examples/               a sample deck and the legacy-navigation shim
tests/                  python unit tests for the server (python -m unittest discover tests)
```

## Known limitations of this first pass

Masks on rotated objects, gradients with more than two stops in the inspector, animation timing and
build-out effects other than disappearing are not implemented. Rich-text editing uses the browser's contenteditable, so pasted text is inserted as plain
text. The editor is developed against Chrome; Safari works but has had less testing.
