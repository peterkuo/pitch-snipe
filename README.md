# Pitch Snipe

**Live site:** [https://peterkuo.github.io/pitch-snipe/](https://peterkuo.github.io/pitch-snipe/)

**Pitch Snipe** (`v001 · Beta`) is an acoustic continuous-pitch ear-training game. Hear a plucked virtual guitar target tone, slide the central string continuously to match it by ear, then press **Lock In** to hear the physical **beat frequency** vanish to zero cents as both wave strings fuse into a single glowing line.

- Continuous frequency string tuning (velocity-adaptive coarse + slow-slide micro-tuning, plus `Fine ¼×` toggle and keyboard arrow control)
- Pure WebAudio harmonic guitar pluck synthesis & dual-tone acoustic beat frequency reveal (zero external audio files, zero microphone access)
- **Daily 5** deterministic seed challenge (`?d=YYYY-MM-DD` shareable) with absolute pitch rank, **9:16 Pitch Accuracy Radar PNG** card export, and one-click Emoji battle report copy
- Unlimited **Practice** mode
- 100% local & offline-ready (`offline.html` single-file download via `Ctrl+S` / `⌘S` or **? → Download offline HTML**)
- 18-language interface selector (`zh-TW` and `en` full UI translations; all 18 `webapp-kit` help/install labels complete)

## Page views

On the official site, [GoatCounter](https://www.goatcounter.com/help/privacy) counts online page visits under the fixed path `/pitch-snipe/`. The request uses a fixed title and a random cache buster. It excludes URL parameters, fragments, user input, pitch scores, and actions. Local previews, offline launches, and downloaded files skip counting.

## Updates and offline use

Browser tabs check for a new release each time you open or reload the page. An installed app keeps a separate copy. Use **? → Check for updates and install** in the installed app to upgrade it. If you are mid-round, finish or reopen the app after updating. Both modes can use their last complete copy offline.

To keep a fixed version, download its offline HTML via Ctrl+S, ⌘S, or **? → Download offline HTML**. The saved file never updates itself even online. Download a new copy after updates.

For iPhone and iPad, use Safari’s Share menu and Add to Home Screen. For Android phones and tablets, open Chrome’s menu and choose Install or Add to Home screen.

Automatic uses the browser’s primary language or English if unsupported. Only language preference, mute state, and daily 5 results are saved locally in your browser.

## Version history

Open Help (?) and expand **Version history** while online to open or download older fixed releases once published.

## Development

Use Node.js 22.15+ or 24+ and Git. Run from the project root.

```sh
node tools/icons.mjs
node tools/prepare-preview.mjs
node --test tools/verify.mjs
node tools/preview.mjs
```

Open [the preview](http://127.0.0.1:4173/). Pass a port number as the last argument if needed.

## Author and license

I write under the pen name TaiOne, which sounds like Taiwan. If these little tools make your day a bit easier, I hope they’ll bring Taiwan a little closer to your heart.

[MIT License](LICENSE) · [Handoff](docs/HANDOFF.md)
