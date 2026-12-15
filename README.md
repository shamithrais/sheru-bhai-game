# 🦁 Sheru Bhai: Bhaukaal Nagar

Browser open-world meme-comedy action game (Chapter 1 vertical slice) built to
`D:\Downloads\SHERU_BHAI_GAME_PLAN.md`: a dense desi city (Chai Chowk, Mall Road,
Fatafat Industrial, Ghat Side + railway edge), Sheru's stolen Bullet *Basanti*,
4 missions, Gabbar the Goat, cow traffic jams, samosa-bribe cop, Bhaukaal Mode slow-mo.

**Every visible 3D object is a real `.glb` model** from `..\game-assets-glb\` (111 unique
assets, optimised into `public\models\`). No code-made box buildings/props — only a painted
canvas ground texture, sky dome, painted signboard planes, particles and invisible colliders.

## Run
```
npm install        (already done)
npm run optimize   (optional; rebuilds public\models from ..\game-assets-glb)
npm run dev        -> http://localhost:5173
npm run build && npm run preview   -> http://localhost:4173  (production; recommended)
```
Play in **real Chrome/Edge with hardware acceleration ON**. Slow PC? Add `?quality=low` to the URL (no shadows, 1x pixel ratio). If the screen stays white, the loading bar now shows the reason — turn on Chrome's "Use graphics acceleration" and hard-refresh (Ctrl+F5).
QA hooks: `?gallery=1&row=N` asset contact sheet · `?play=1` auto-start ·
`?cam=x,y,z,tx,ty,tz&still=1` fixed screenshot camera.

## Controls
WASD move · mouse-drag camera / wheel zoom · Shift sprint · Space jump ·
Click/F punch (3-hit combo) · Q Gabbar ram 🐐 · E enter vehicle / talk ·
H honk 📣 · Tab phone 📱 · M mute. Touch: joystick + buttons on mobile.

## Stack & structure
Vite + Three.js (ACES tone mapping, soft shadows, fog), custom flat-ground arcade
physics (invisible AABB colliders from GLB footprints — no physics-engine WASM needed),
fully synthesized WebAudio (dhol/tabla loop, honk, engine — no audio files).
See `CONTRACT.md` for the studio module map, `..\game-assets-glb\INDEX.md` for the asset
catalogue, `QA_REPORT.md` for visual QA, `CREDITS.md` for licensing notes.

Status: Chapter 1 — M1 Basanti Gayab, M2 Chai Delivery, M3 Cow Jam, M4 Fatafat Takraav
(3-goon brawl + Tiger Tandon boss). Free-roam after credits card.
