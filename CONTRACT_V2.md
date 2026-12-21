# SHERU BHAI v2 OVERHAUL CONTRACT (user playtest: "unplayable T-pose glide, bad driving/story")

Director: main agent. Read CONTRACT.md (v1) first for world/POIs/core APIs. This file overrides v1 where they conflict.

## Ownership (edit ONLY your files)
- Director: `src/main.js`, `CONTRACT_V2.md`, integration/QA, final build+preview restart
- W1 Rigging: `tools/rig_characters.py`, `tools/rig-backup/**`, overwritten `public/models/02-characters/*.glb` (+ goat/aurochs/horse in 03-animals if time)
- W2 Crowd&Animation: `src/npc/crowd.js`
- W3 Driving&Vehicles: `src/vehicles/vehicles.js`
- W4 Town densify: `src/world/city.js`
- W5 Story data: `src/data/missions.json`, `src/data/dialogues.json`
- W6 Missions fix: `src/missions/missions.js`, `src/ui/dialogue.js`
- W7 Player v2: `src/player/controller.js`
- W8 Perf/env: `src/world/environment.js`, `src/core/loader.js` (shadow flags only, keep template cache + precise normalize intact)

## W1 Rigging spec (the critical fix: T-pose → walking people)
Inputs: `public/models/02-characters/*.glb` (21 files, already optimized; ORIGINALS safe in `game-assets-glb/`).
Pipeline (Python: trimesh + pygltflib via pip into a venv under tools/ or user site; NO Blender download):
- For each humanoid GLB **without** a skin: build a skeleton from the mesh bbox (authored units, before loader normalization):
  bones: `hips, spine, neck, head, upperArm_L, forearm_L, hand_L, upperArm_R, forearm_R, hand_R, thigh_L, shin_L, foot_L, thigh_R, shin_R, foot_R`.
  Landmarks from bbox: minY..maxY height H; hips y=0.52H; spine 0.68H; neck 0.84H; head top H; shoulders x=±0.13W at y=0.80H (W=bbox width; for T-pose arms extend to ±0.5W: elbow x=±0.30W y=0.80H, hand x=±0.48W);
  legs: thigh hip (±0.09W,0.52H)→knee(±0.10W,0.26H), shin→ankle(±0.10W,0.03H), foot forward +0.06H z (assume facing +z; if model faces -z the walk still works, direction of travel is set by crowd heading — foot toe direction cosmetic).
  Weights: for each vertex, distance to each bone SEGMENT (point-segment), weight = exp(-(d/(0.09H))²) masked to top-4 influences, normalized. Vertices above neck landmark → head/neck weights dominate naturally by distance. This must keep REST POSE identical to the original render (bind pose = original geometry).
- For GLBs **already skinned** (sanjay, dhoti, metaverse, police_man, theft_auto, male_character, others with skins): keep geometry+skeleton; add animation clips only, matching bones by lowercase name regex (thigh|leg|knee, shin|calf, foot, arm|shoulder, forearm|elbow, hand|wrist, spine|chest, neck|head, hips|root|pelvis). If <6 bones matched, skip clips and report (runtime procedural fallback will cover).
- Bake two animation clips into every rigged file (glTF animations, names EXACTLY `Walk` and `Idle`):
  - `Walk`: 1.0s loop, keys every frame @24fps. Thighs swing sin ±0.48rad opposite phase; shins bend lagging (extra +0.35rad when leg back/lifting); feet counter-rotate; upperArms swing ∓0.38rad opposite to same-side leg; forearms bent ~0.5rad + swing; hips bob y ±0.025H at 2× frequency + slight roll (rotation.z ±0.05); spine counter-yaw ±0.06. Rotation channels as quaternions (axis-angle→quat), hips also translation.y bob.
  - `Idle`: 2.0s loop: breathing spine pitch ±0.02, arms hang sway ±0.03, weight shift hips x ±0.01H. Subtle.
- Quadrupeds (stretch, after humans): goat/aurochs/horse — legs by quadrant (x/z sign + bottom 45% height), spine along body axis (longest horizontal axis), head at front-top; `Walk` leg swing diagonal pairs. If >30min risk, skip and report (bobbing fallback stays).
- Verify per file: re-parse output GLB (pygltflib), assert skins+Walk+Idle exist, vertex count unchanged, bbox at rest ≈ original bbox (±2%). Backup pre-rig files to `tools/rig-backup/<cat>-<name>`. Report per-file: rigged-from-scratch / clips-added / skipped+why.
- IMPORTANT: do not touch textures/materials/geometry positions. Output must still load via three GLTFLoader + MeshoptDecoder (recompress with meshopt via gltf-transform CLI after python writes uncompressed GLB: `optimize --compress meshopt --texture-compress webp --texture-size 512`).

## Runtime animation (W2 crowd + W7 player)
Loader `startAnim(group, name)` already exists (group.userData.gltf set by placeModel clones). After placing a character:
- has Walk clip → `startAnim(g,'Walk')`, store action; `action.timeScale = clamp(speed/1.45, 0.6, 1.6)` per frame from actual walker speed; Idle clip → for vendors/standing: play Idle. Crossfade: just switch actions with fadeIn(0.15) when state changes (walk<->idle by speed threshold 0.3).
- No Walk clip (skipped rigs) → keep current procedural bob/sway fallback. NEVER double-animate (if Walk playing, skip procedural limb/bob except heading).
Driver note: `startAnim` returns mixer; update `group.userData.mixer.update(dt)` in owner update. For clones from template cache, gltf.animations reference the ORIGINAL gltf clips ✓ (clips are immutable, actions per-mixer).

## W2 Crowd expansion (crowd.js)
- Walkers 14 → **42**: duplicate specs (same rels reused 2-4× with scale 0.92–1.08 via placeModel size override = 1.75*scale, speed 1.1–2.0). Some walkers tinted: clone materials per-walker ONLY for tinted subset (material.clone() + color multiply 0.85–1.1 warm variation) — cap tinted at 12 (texture memory).
- Waypoint networks (sidewalk loops around ALL districts): plaza circle r13; N-S avenue both sides (x=±7, z=-60..60 pingpong); E-W avenue; NE market street; Mall Road west sidewalk; temple path loop (around temple/wedding/cricket); industrial perimeter loop (x 20..55, z 18..58 rect); ring-road inner sidewalk rect (±58). Assign walkers across loops (density: plaza/chowk 12, avenues 12, market 6, mall 4, temple 4, industrial 4).
- Crossings: when a loop crosses an avenue endpoint, waypoint pause 0-0.8s (looking traffic joke: pause + head turn).
- Vendors 4 → **12** at shop fronts: tapri customer (dhoti spot), salon, paan, kirana, bhelpuri delivery point, mall boutique (urban house), garage/industrial gate x2, temple priest (old_man), station vendor. Idle anim if available else sway.
- Cows: also push cow targets into ctx.targets {pos, hit(dmg,from){ clearCow } } so punches/Gabbar work (mission synergy).
- Gabbar goat: if rigged Walk clip exists use it (timeScale by speed); else keep bob. Ram behavior unchanged.
- Goons/boss: Walk clip while chasing (timeScale by speed), Idle when inactive/standing; keep hit/death logic. Boss entrance caption handled by missions.

## W3 Driving v2 (vehicles.js) — replace driving feel
- Bicycle steering: steerInput smoothed (steer += (target-steer)*min(1,dt*7)); headingRate = steer * (1.6 / (1+speed*0.06)) rad/s * sign(speed) — less twitchy at speed, tight at low speed. Throttle accel curve: accel * (1 - speed/maxSpeed*0.55). Brake/reverse: S throttle decel then reverse to -0.35max. **Space = handbrake** while driving (strong decel + turn boost 1.5×, tyre screech if audio has it — guard optional).
- Body feel: group roll = -steer*speedFactor*0.06 rad, pitch on accel/brake ±0.03, smoothed. Wheel spin from speed/radius; front wheels yaw by steer*0.45 if wheel nodes named wheel...front/left/right patterns exist (collect once, best-effort).
- Collisions: resolveCircle vs colliders (existing) + on strong hit (penetration resolved >0.3m): speed *= 0.35, emit 'vehicle-hit' (shake/sound hooks in main via on()), small bounce-back heading nudge.
- Off-road: `isOnRoad(x,z)` internal (avenues |x|<6.5 or |z|<6.5 for |coord|<120; ring rect bands; plaza circle (0,14) r17; station forecourt rect x[-26,26] z[-90,-79]): off-road maxSpeed*0.45 + drag + emit 'offroad' state (main/camera shake optional).
- Traffic v2: existing thiefAuto loop speed 5.2 (catchable on foot sprint 7.5); trafficCar inner loop; ADD: auto2 ring CCW opposite lane (offset waypoints inward 3m), bus on ring CW speed 6 pause corners, rickshaw avenue loop (x=2 lane, z -50..50 pingpong with turnaround pauses). ALL non-drivable traffic (drivable:false). Parked: + Alto at mall (already), + Buzz remains, add indian_trunks truck parked industrial gate (drivable ok), cycle rickshaw drivable exists.
- Enter/exit: exit places player 1.2m to vehicle LEFT side (heading-relative), facing vehicle. Expose `this.driving` fields {speed, heading} unchanged for main/audio.

## W7 Player v2 (controller.js)
- Movement smoothing: velocity lerp (accel 12/s ground), turn toward move dir shortest-angle at 10 rad/s max. Speeds: walk 4.2 walk-anim sync, sprint 7.5.
- Animation: if Sheru rigged Walk/Idle exist: Walk action timeScale = speed/1.45 (sprint ~1.9), Idle when speed<0.3 (fade 0.15), keep procedural punch twist/lunge on TOP (root rotation only, no bob conflict: disable bob/sway when Walk playing). Jump: Walk continues, add root y from jump physics already.
- Camera: collision pull-in — desired cam pos (spherical) vs ctx.colliders AABBs in XZ: compute max t∈[0.3,1] such that point camPos(t) not inside any expanded AABB (expand by 0.3); place camera at that t (min 1.2m from focus). FOV: base 58, sprint +6, driving speed +8 (updateProjectionMatrix when changed >0.1). Land squash: on landing vy<0→0, model scaleY 0.92 recover 8/s.
- Punch unchanged API (targets, combo, emits).

## W4 Town densify (city.js) — "little town, not city not village"
- +30-40 placements reusing existing rels ONLY (no new unique models except already-used): infill houses NW (second row behind first, varied rot 0/90/180/270 facing street), NE shop row extensions (kirana/salon/paan repeats with different signboards: HOTEL, GARAGE, SWEETS, MOBILE SHOP), SE godown row + truck parking line, SW temple houses row small.
- Town boundary: perimeter wall segments (indian_wall rel repeats) along south (z=105) and east (x=105) edges with gaps at roads; tree rows (mango+palm repeats) along south/east edges + scattered in district gaps; fields suggestion: large flat dirt patches already in ground texture west side — add fence-line walls + hay? (barrels/bollards clusters) west edge.
- More street life props: dustbins/benches/bollards at chowk corners + temple steps; poles fill gaps (every ~25m already — add ring road corners).
- Colliders for every solid placement (existing P(...,true) pattern). NO panipuri/bhelpuri-citymap/2nd-coach/tulsi-extra re-adds (perf removals from v1 QA — keep removed; bhelpuri_shop_by_ajay tapri placement RESTORED in v1 fix? No — it was restored then found skinned-giant... it is currently placed; v2 precise-skin loader fix makes it render correct, keep it).
- Keep total placed-tris growth <15%: prefer low-tri rels for repeats (houses 0.08-1.1MB files, poles, trees mango 127k... limit mango repeats ≤4 new).

## W5 Story data v2 (data/*.json — rewrite, same schema)
Problems to fix: objectives unclear, M1 ends with talk at tapri after long chase (confusing), dialogue meanders.
- M1: goto tapri → talk Chintu → 3 clue gotos (each with a ONE-line toast/dialogue beat? keep goto, text hints) → chase (text: "Auto ke peeche — ThOKO ya pakdo! Sprint works too") → **goto tapri** ("Chintu ko sach batao") → talk Chintu (confession payoff). 
- M2: intro mummy_call kept (choice), deliver 3 pois time 120, objective text counts down progress.
- M3: clearCows text mentions H (honk) / Q (Gabbar) / punch; collect laddoo spots near chowk (missions.js places them — data only n=5).
- M4: goto warehouse → fight → boss (add mid dialogue d_m04_tigertalks? keep intro/outro, add one short Tiger taunt dialogue triggered... schema has no mid-mission dialogue hook except talk objectives — insert talk objective at boss_arena before boss: talk poi boss_arena dialogue d_tiger_intro (short), then boss. Update missions.json accordingly (runner supports talk anywhere).
- Dialogue rewrite: every line ≤12 words, punchier, running gags (Gabbar, samosa bribe, cockroach), clear objective cues in last line of each intro ("Kal salon wala clue..."). Keep speaker names + choice in d_mummy_call. Add d_tiger_intro (4 lines). Ensure every referenced id exists.
- JSON schema EXACTLY as v1 (missions: id,title,district,intro?,objectives[{type,poi/dialogue/pois/time/n/kind/vehicle/catchR/text/r}],reward,outro?; dialogues map id→[{speaker,text,en,fx?,choice?}]).

## W6 Missions fix (missions.js + dialogue.js)
- Objective beacon: gold additive cylinder pillar (h=7,r=0.7, transparent 0.35, depthWrite false) + ground ring at current objective target (goto/talk/deliver-current/collect-next-laddoo/boss_arena/warehouse), pulse opacity; hidden during chase (target = thief auto pos — beacon follows car, smaller h=4). Export `getTargetPos()` already exists — extend to chase.
- `nearTalkPoi()` + `interactLabel()` for main prompt ("E — Chintu se baat karo" / "E — Tiger se takraav").
- Chase: on begin set thiefAuto speed 5.2 if field exists; catch radius obj.catchR||3.4 (data 3.2 keep).
- Fail/retry: `retryObjective()` resets deliver timer/full pois, fight respawns goons (crowd.spawnGoons + reset positions via crowd API if exists else hp reset), boss resetBoss exists ✓; collect resets laddoo visibility/count.
- Dialogue.js: keep API; fix: advance also on KeyE already; add skip-all on long-press? keep simple. Ensure choice buttons keyboard 1/2 select.

## W8 Perf/env (environment.js + loader.js shadow flags)
- `updateEnvironment(dt, t, focusPos)`: sun shadow camera follows focus (snap sun.position = focus + sunDir*120, target=focus, round to 4m grid to avoid shimmer) when focusPos provided.
- Quality v2: low {pr1, shadows off, fog190}, medium {pr1.25, shadow1024, fog280}, high {pr min(dpr,2), shadow2048, fog340} (medium PR was 1.5→1.25).
- Loader `enableShadows`: skip castShadow for meshes with <300 triangles (index count<900) — tiny props don't need casters; characters/buildings keep.
- Do NOT touch template cache / precise normalize / retry logic (director just fixed; coordinate via git diff review).

## Director integration (main.js)
- Pass focusPos to updateEnvironment each frame; interact prompt from missions.nearTalkPoi(); mission-fail respawn-in-place (no teleport home) via flag from 'mission-failed' event; vehicle-hit camera shake (small, decay) + audio thud if available; keep auto-low GPU detection; rebuild dist; restart preview 4173 (24h timeout!) + dev 5173; QA screenshots + scripted playtest (walk/talk/drive/chase) via tools/qa-one.mjs extensions.

## Acceptance (director verifies before handover)
1. Boot <25s to Ready on 4173 (headless Chrome), 0 pageerrors, context alive at spawn (low).
2. Screenshots: spawn (NPCs walking with limb swing visible mid-stride), chowk, cowjam (bull moving), mall road (denser), industrial, ghat, driving shot (vehicle moving on road).
3. Scripted: player walks forward (pos changes), drives auto forward (pos changes, heading sane), dialogue advances, M1 goto completes via teleport+walk.
4. No giant/floating/sunk people (probe precise bboxes for characters: sy≈1.75±0.3 for all placed humanoids except chibi/med override).
