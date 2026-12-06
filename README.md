# WebQuaver

Play your Quaver mapsets in a web browser. Drag in songs you exported from Quaver
and play them with the keyboard: vertical scrolling 4K / 7K (and other key counts),
hit judgement, combo, accuracy, score and a results screen.

This is an unofficial fan project. It doesn't include any songs, art or assets from
Quaver. It only reads the files you give it.

## Getting songs in

1. In Quaver, right-click a song in song select and choose **Export**. You get a `.qp` file.
2. Open WebQuaver and drag the `.qp` file(s) onto the page (or click **Add .qp files**).
   You can also drop a song folder that has `.qua` charts and its audio file in it.

Songs are kept in your browser (IndexedDB), so they're still there next time you open
the page. Nothing is uploaded anywhere.

## Playing

| | |
|---|---|
| 4K keys | `D F J K` |
| 7K keys | `S D F Space J K L` |
| Pause / resume | `Esc` |
| Song select | click a difficulty, `↑ ↓` to change, `Enter` to play |
| Results | `R` retry, `Enter` back |

Settings (top right) has scroll speed, audio offset, song rate, downscroll / upscroll,
background dim, lane width, an option to ignore scroll velocity changes, autoplay, and
key rebinding for every key count.

### What's supported

- `.qp` archives (zip) and loose `.qua` + audio
- Normal notes and long notes (hold + release judgement)
- Scroll velocities, including timing groups and maps where BPM affects scroll speed
- Scratch-key modes (4K+1, 7K+1)
- Background images
- Personal bests per difficulty

Audio has to be a format your browser can decode (MP3 works everywhere; OGG works in
current Chrome, Firefox, Edge and Safari 17+).

### Judgement windows (ms, either side)

Marvelous 18 · Perfect 43 · Great 76 · Good 106 · Okay 127 · Miss 164.
Long note releases get 1.5× those windows.

## Running it

It's a static site with no build step, but it has to be served over HTTP (ES modules
don't load from `file://`):

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

To host it for free, enable **GitHub Pages** for this repository
(Settings → Pages → Deploy from a branch → `main`, folder `/`).

`tools/make_sample.py` generates a small test mapset (`python3 tools/make_sample.py sample.qp`).

## Credits

- [js-yaml](https://github.com/nodeca/js-yaml) (MIT), vendored in `vendor/`.
