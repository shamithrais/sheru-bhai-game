# SHERU BHAI: BHAUKAAL NAGAR — build contract (all subagents MUST follow)

Browser game: Vite + Three.js (vanilla ESM JS). Read `D:\Downloads\SHERU_BHAI_GAME_PLAN.md` for story/tone.
**Hard rule (user + plan §5): NO primitive/box buildings or props created in code.** Every visible
building, vehicle, character, animal, furniture, prop is a real `.glb` from `game-assets-glb/`
(optimised copies in `public/models/`). Code-made surfaces allowed ONLY: ground plane with painted
canvas texture (roads/plaza), sky dome, signboard PAINTED canvas planes, particles, invisible colliders.

## File ownership (edit ONLY your files; never run npm install / dev server / build)
- Director (main agent): `package.json`, `vite.config.js`, `index.html`, `src/main.js`, `src/core/*`, `CONTRACT.md`
- W1 asset pipeline: `tools/optimize-assets.mjs`, `public/models/**`, `asset-manifest.json`
- W2 player: `src/player/controller.js`
- W3 vehicles: `src/vehicles/vehicles.js`
- W4 city: `src/world/city.js`
- W5 crowds: `src/npc/crowd.js`
- W6 missions+dialogue runner: `src/missions/missions.js`, `src/ui/dialogue.js`
- W7 data: `src/data/missions.json`, `src/data/dialogues.json`
- W8 HUD: `src/ui/hud.js`, `src/ui/hud.css`, `src/ui/minimap.js`
- W9 audio: `src/audio/audio.js`
- W10 fx: `src/fx/fx.js`
- W11 environment: `src/world/environment.js`
- W12 gallery QA: `src/debug/gallery.js`, `QA_REPORT.md`

## World conventions
Units = metres. `x` east+, `z` south+ (north = -z). Ground y=0 flat everywhere. World 240x240.
Roads (painted in ground texture; city worker may redraw finer via canvas texture it owns in city.js):
main N-S avenue x=0 w=10, main E-W avenue z=0 w=10, ring road at x=±62/z=±62 w=8, chowk plaza circle centre (0,14) r=16.

POIs (city.js MUST export these exact keys; coords are the agreed anchors):
```
tapri (-6,24)          chintu (-4,22)        clue_salon (18,-16)     clue_paan (30,-6)
clue_police (8,-24)    delivery_kirana (24,-20)  delivery_bhelpuri (14,-2)
cow_jam (0,-18)        mall_road (-34,-30)   industrial_gate (34,22) warehouse (38,30)
boss_arena (46,40)     temple (-44,52)       wedding_stage (-36,44)  cricket (-52,30)   station (0,-92)
```
Player spawn (-2,28) facing north. Districts: NE Chai Chowk market (x>10,z<-10),
NW Mall Road (x<0,z<0), SE Industrial (x>10,z>10), SW Ghat/temple (x<0,z>10), railway along north edge z=-92.

## Core APIs (already implemented by director in src/core — import, don't redefine)

`src/core/state.js`: `S` state object {money:20, bhaukaal:0..100, bhaukaalMode:false, hp:100, samosas:0,
missionIdx:0, flags:{}, mode:'menu'|'playing'|'driving'|'dialogue', lang:'hinglish', quality:'high', muted:false};
`on(evt,fn)`, `emit(evt,...args)`, `addBhaukaal(n)` (emits 'bhaukaal', at >=100 emits 'bhaukaal-full'),
`addMoney(n)`, `hurtPlayer(n)` (emits 'player-hurt'; hp<=0 emits 'player-dead'), `healPlayer(n)`.

`src/core/input.js`: `Input` singleton — `axisX/axisZ` (-1..1, WASD+touch), `sprint`, edge flags
`pressedJump/Interact/Punch/Special/Honk/Phone/DialogueNext` (set true on event), `lookDX/lookDY` (accumulated
drag deltas, read+clear each frame), `zoomDelta`, `anyKey`. `initInput(canvas)`, `clearFrameEdges()` (main calls
end of frame). Left-click without drag = Punch edge (main/dialogue may consume as DialogueNext by mode).
Keys: Whip: Space jump, E interact, F or click punch, Q special(Gabbar), H honk, Tab phone, M mute.

`src/core/physics.js`: `resolveCircle(pos, radius, colliders)` — push a {x,z} out of AABB colliders
`{x,z,hx,hz}` (axis-aligned approx). `circleHit(a,ra,b,rb)`.

`src/core/registry.js`: `ASSET_SPECS` map: relPath -> {mode:'height'|'max', size, cat}. Covers all 111 unique GLBs.
Hero aliases: sheru='02-characters/sheru_bhai.glb', chintu='02-characters/chibi_indian_child.glb',
basanti='01-vehicles/1948_indian_chief_black_hawk.glb', rider='02-characters/indian_bikes_driving_3d_character_model.glb',
auto='01-vehicles/autorikshaw_-_indian_tuk_tuk.glb', gabbar='03-animals/goat.glb',
bulls=['03-animals/bull.glb','03-animals/aurochs.glb'].

`src/core/loader.js`:
- `initLoader()` once (meshopt decoder).
- `loadModel(rel)` -> cached parsed glTF (clone template; don't mutate).
- `placeModel(rel, {parent, x,z, rotYDeg, mode, size, rxDeg, rzDeg})` -> Promise<Group>: clones (SkeletonUtils
  when skinned), uniformly scales so Box3 height (mode 'height') or max dimension (mode 'max') == size (registry
  default if omitted), grounds minY=0, centres XZ at origin, sets cast/receive shadow. `group.userData.footprint={hx,hz,h}` metres.
- `startAnim(group, gltf, nameOrIndex)` -> AnimationMixer stored at `group.userData.mixer` (call `.update(dt)` in owner update).
- `enableShadows(group)`.

Collision rule: buildings/large props get AABB colliders in city.js from `userData.footprint` (hx=width/2 etc.),
rot 0/90/180/270 only for big items so AABB stays accurate. Player/vehicles resolve against them.

## Module contracts (ctx = {scene, camera, renderer, placeModel, loadModel, colliders:[], pois:{}, fx, audio})
1. `environment.js` (W11): `initEnvironment(ctx)` — sky dome (canvas gradient), fog, hemisphere+golden-hour
   directional sun w/ shadows, ambient dust Points optional. `applyQuality(ctx,q)` ('low'|'medium'|'high'):
   pixelRatio 1/1.5/2, shadow map 1024/2048/2048, toggle shadows low. Emits nothing.
2. `player/controller.js` (W2): `class PlayerController` ctor(ctx) builds Sheru via placeModel('sheru' path),
   camera rig (orbit: yaw/pitch from Input.lookDX/DY, wheel zoom clamp 3..14, pitch clamp -0.1..1.1, smooth follow).
   `update(dt)`: WASD camera-relative move (walk 4.2, sprint 7), Space jump+gravity, walk bob/sway procedural
   (models are mostly static: bob y, slight rotZ sway, face move dir; punch anim = quick arm-less pop: scale/rot jab + emit 'punch').
   Punch (edge): if enemy within 2m in front arc -> damage via targets list `ctx.targets` (entries {pos:Vector3-like {x,z}, hp, hit(dmg,fromPos), group}).
   Combo: 3 hits within 1.2s window -> bonus dmg + emit 'combo-finisher'. Emits 'punch' always (audio/fx hook).
   `setDriving(on)` hides/shows player group; `pos` = group.position; `faceHeading()` getter. While driving player pos follows vehicle (main syncs).
   Dodge: double-tap? skip. HP handled by state.
3. `vehicles/vehicles.js` (W3): `class VehicleManager` ctor(ctx): `addDrivable(rel,{x,z,rotYDeg,kind,size})` (kind:'bike'|'auto'|'car'|'bus'|'truck'|'rickshaw'),
   `update(dt)`: when `this.driving` active vehicle uses Input.axis (W/S throttle, A/D steer) arcade physics
   (accel, grip, maxSpeed by kind: bike 16, auto 11, car 15, bus 9, truck 9, rickshaw 6; reverse; offroad drag if |x|>… keep simple: steering speed-scaled,
   wheel spin if child names match /wheel|tyre/i else skip), collides vs ctx.colliders (circle r=maxDim*0.42), honk edge -> audio.honk() + emit 'honk' + addBhaukaal if cow near (main decides).
   `enter(v)` sets driving, hides player (bike: attach rider clone on basanti seat approx offset stored), emits 'driving-start';
   `exit()` restores. `nearest(pos,maxDist)`. `thiefAuto` support: `addTrafficAuto()` looping ring-road rectangle path (±62) speed 5.5, returns vehicle obj {group,pos,update} for mission chase;
   traffic auto pauses at corners briefly comedically. Traffic cars: 2 parked/driving loop opposite direction.
4. `world/city.js` (W4): `async buildCity(ctx)` — ground canvas texture (asphalt roads w/ markings, plaza, dirt
   district tint variation, pavement edges painted), then place EVERY registry asset at least once (111 checklist;
   repeats for houses/poles/chairs allowed & encouraged for kitbash density: rows of shops along NE streets,
   houses NW, warehouses SE, temple SW, railway north edge, furniture clusters at tapri/shop fronts/warehouse interior,
   small props (kettle, pot, dhol, carrom...) at temple/plaza/cricket). Long orientation: align building fronts to
   their street. Returns {colliders, pois, spawn:{x,z,rotYDeg}}. Also export `DISTRICTS` labels for minimap.
   Signboards: painted canvas-texture planes (e.g. "CHAI TAPRI", "PAAN", "SALON", "KIRANA") mounted on shop-front GLBs — planes OK, boxes not.
   The 108MB city-map GLB (`11-environments-scenes/...`) place far north-east beyond edge scaled max=260 as backdrop skyline, no collider.
   Railway coach+track+platform+station along z=-92 west-east line.
5. `npc/crowd.js` (W5): `class Crowd` ctor(ctx): `update(dt)`; `walkers`: ~14 NPCs (varied character GLBs) walking
   sidewalk loops (rectangles offset from roads/around plaza), procedural bob/sway, face heading; `vendors`: static
   placed at stalls; `cows`: [{group,pos,cleared}] bull at cow_jam (use animated bull with startAnim 'Bull_game_Idle/Trot' if present else bob) + aurochs x2 nearby fields;
   `clearCow(c)` animates it wandering off; `gabbar` goat follows player at offset, `ram()` dashes to nearest enemy/cow within 7m, knockback + emit 'gabbar-ram', cooldown 6s;
   `enemies`: goons (spawned inactive until mission) {group,pos,hp:30,hit(),update AI chase player <12m, punch player cd 1s dmg 8 when <1.6m, knockback on hit, death fall (rotate to ground) + respawn by mission};
   `boss`: Tiger (indian_man_rich) hp 150 at boss_arena, bigger reach, emits 'boss-hit'/'boss-dead'. All enemies exposed via `ctx.targets` push.
6. `data/*.json` (W7): missions.json = array of 4 missions (schema below), dialogues.json = map id->lines[]
   {speaker,text,en} (Hinglish <=12 words/line, use plan §3 sample lines verbatim where apt, original jokes).
   Missions: m1_basanti_gayab (goto tapri -> talk chintu -> goto clue_salon/paan/police -> chase thiefAuto -> talk goon),
   m2_chai_delivery (mummy choice event -> deliver 3 pois timed 90s), m3_cow_jam (clear 3 cows via honk/gabbar/punch -> collect 5 laddoo),
   m4_industrial_brawl (goto warehouse -> fight 3 goons -> boss Tiger at boss_arena). Rewards money/bhaukaal per plan.
7. `missions/missions.js` (W6): `class MissionRunner` ctor(ctx incl. dialogue, crowd, vehicles, audio, fx, hud callbacks):
   `start(idx)`, `update(dt)`, `current`, `completeMission()` (S.money+=, save emit 'save', banner, auto-start next after dialogue).
   Objective types: goto{poi,r=3,text}, talk{poi,dialogue}, chase{vehicle:'thiefAuto',catchR:3.2}, deliver{pois[],time:90},
   clearCows{n:3}, collect{kind:'laddoo',n:5}, fight{count:3}, boss{}. Runner spawns laddoo collectables (cricket-ball GLB tinted gold
   material clone, spinning, pickup r=1.4 at preset spots near cricket/plaza/temple), activates goons/boss, checks cow cleared flags.
   On fail (timer/hp) emit 'mission-failed' (main shows meme fail screen, retry from objective start).
8. `ui/dialogue.js` (W6): `class DialogueRunner` ctor(ctx): `play(id, onDone)` — uses #dialogue-box DOM, typewriter-ish
   reveal, Input DialogueNext/click/E advances, sets S.mode='dialogue'/'playing', speaker colours, optional choice:
   line.choice=[{label,bhaukaal,reply}] rendered as buttons in #dlg-next area (click). `isPlaying`.
9. `ui/hud.js`+`hud.css`+`ui/minimap.js` (W8): `class Hud` ctor(ctx): binds DOM (ids in index.html), `update(dt)` refreshes
   money/hp/bhaukaal bars from S, `setObjective(t)`, `toast(title,sub)`, `caption(text)` big meme flash, `showFail(text)`,
   phone toggle (Input.phonePressed edge handled in update -> #phone-panel with big minimap + mission list from S + buttons:
   lang toggle sets S.lang & emits 'lang', quality select emits 'quality', mute button). TouchControls: joystick on
   #joy-base/#joy-knob sets Input.touch axis; buttons #t-punch/#t-jump/#t-special/#t-enter/#t-honk set Input edges; shown only on touch (pointer:coarse) via CSS.
   `class Minimap` ctor(canvas,ctx): `draw({playerPos,heading,pois,markers,cows,enemies})` top-down 240m->canvas, roads from DISTRICTS rects passed in ctor opts, dots+mission star.
   Screenshot/clip/pause buttons wire: #btn-shot,#btn-clip emit 'take-shot'/'take-clip' (main implements), #btn-mute -> audio.toggleMute + S.muted.
10. `audio/audio.js` (W9): `class GameAudio` singleton `export const audio=new GameAudio()`; lazy AudioContext on first
    `unlock()` (main calls on Play click). Methods: `honk()`, `punch()`, `hit()`, `collect()`, `missionWin()`, `uiClick()`,
    `setEngine(speed01,on)` (oscillator+gain follow), `startMusic()` (procedural dhol/tabla loop scheduler, low volume),
    `setBhaukaalMode(on)` (distortion saw riff layer), `toggleMute()` syncs S.muted. All synthesized (no audio files).
11. `fx/fx.js` (W10): `class Fx` ctor(scene): pooled Points systems; `burst(pos,{color,n,speed,life,gravity})`,
    `confetti(pos)`, `dustPuff(pos)`, `sparkHit(pos)`, `update(dt)`, `setBhaukaal(on)` (ambient sparkles around player
    handled via `updateAround(pos)`). Simple additive materials. Also `steamAt(pos)` continuous emitter for tapri kettle.
12. `debug/gallery.js` (W12): `async buildGallery(ctx)` — grid of ALL 111 registry assets on ground rows, camera preset
    done by main (?gallery). Each labelled only in QA_REPORT.md (index order). No labels in 3D.

## main loop contract (director)
update order: environment(none) -> missions.update -> dialogue handled internally -> if driving vehicles.update + sync player pos to vehicle seat else player.update
-> crowd.update -> fx.update -> hud.update -> minimap.draw -> render. Bhaukaal mode: world timescale 0.35 (dtWorld), player dt full, 8s then drain.
Interact (E): nearest vehicle <3m -> enter; else if near talk poi & mission expects -> missions handles via objectives proximity automatically (talk triggers when E pressed near poi: missions checks Input edge itself).
Save: localStorage 'sheru-bhai-v1' {money,missionIdx,samosas,flags} on 'save' event.
