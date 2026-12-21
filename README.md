# 🦁 Sheru Bhai: Bhaukaal Nagar

Browser open-world meme-comedy action game (Chapter 1 vertical slice) built to
`D:\Downloads\SHERU_BHAI_GAME_PLAN.md`: a dense desi city (Chai Chowk, Mall Road,
Fatafat Industrial, Ghat Side + railway edge), Sheru's stolen Bullet *Basanti*,
6 missions, Gabbar the Goat, cow traffic jams, samosa-bribe cop, Bhaukaal Mode slow-mo.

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
H honk 📣 · F1 help · Tab phone 📱 · M mute. Touch: joystick + buttons on mobile.

Driving: W/S throttle & brake-reverse (hold S at speed to brake, keep holding to reverse) ·
A/D steer (smoothed bicycle steering) · **Space handbrake** (tight turns, quick stops) ·
E exit (you step out on the vehicle's left). Dirt/off-road slows you to 45% — stick to roads!

## Game flow (v4)
- **Checkpoints**: every objective is saved (`localStorage` v2 save). The menu offers
  **Continue** (resume at the exact mission step) and **New Game** (wipe + Mission 1).
- **Mission complete card**: stays up until you pick Next / Replay / Menu.
- **Fail screen**: timer runs out or Sheru goes down → Respawn retries from the checkpoint.
- **Replays**: after finishing a mission it can be replayed from the SheruPhone (Tab) or
  the chapter-end card without touching story progress.
- **Chapter end**: finishing Mission 6 shows the chapter card → Free Roam (jobs + replays).

## v2 overhaul (animation & feel)
Every character GLB in `public/models/02-characters/` is now rigged with baked
**Walk + Idle** animation clips (see `tools/rig_characters.py`): static T-pose meshes
got a fitted skeleton with smooth skin weights, already-skinned models got matching
clips. Goat/horse/aurochs quadrupeds also walk. The crowd has 42 walkers on sidewalk
loops across all four districts plus 15 shop/temple/station characters, cows can be
punched, traffic gained an auto, a ring-road bus and an avenue rickshaw, mission
objectives show a golden beacon pillar, and the town gained ~114 placements
(second house rows, market infill, boundary walls) for a denser small-town feel.

## Stack & structure
Vite + Three.js (ACES tone mapping, soft shadows, fog), custom flat-ground arcade
physics (invisible AABB colliders from GLB footprints — no physics-engine WASM needed),
fully synthesized WebAudio (dhol/tabla loop, honk, engine — no audio files).
See `CONTRACT.md` for the studio module map, `..\game-assets-glb\INDEX.md` for the asset
catalogue, `QA_REPORT.md` for visual QA, `CREDITS.md` for licensing notes.

Status: Chapter 1 complete — M1 Basanti Gayab, M2 Chai Delivery, M3 Cow Jam, M4 Fatafat Takraav
(3-goon brawl + Tiger Tandon boss), M5 Basanti Express race, M6 Ghat Ki Gang (wedding brawl +
Pandit ji). Then Free Roam with repeatable jobs and per-mission replays.
