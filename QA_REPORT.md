# Sheru Bhai: Bhaukaal Nagar - Visual QA Report

## Director visual pass (Chrome headless D3D11 + probe scripts, screenshots in qa-shots/)
Verified rendering: spawn/tapri, Chai Chowk, Mall Road, Ghat/cricket, Cow Jam. Fixes applied during pass:
1. **Loader grounding bug (critical):** centring offset was double-scaled (s²) for cm/mm-authored models → floating/sunk/offset placements everywhere. Fixed bake math (`loader.js` `_off`). All placements now minY≈0 (probe2).
2. **Skinned-model stretch (dhoti 6.9m, bull giant):** normalize measured bind-pose bbox; now uses precise skin-aware Box3 after `updateMatrixWorld(true)`. Dhoti vendor + animated bull render at correct scale (spawn6/cowjam3 shots).
3. **Axis bugs:** salon_sign + kalsi registry height→max (kalsi was a 32m disc covering the plaza; salon sign was 68m long).
4. **Lying character:** indian_old_village_man rotated rx:+90 in registry (now upright 1.75m).
5. **Perf:** city-map backdrop (7,463 instances) removed from city (still in ?gallery); 2nd coach + extra tulsi placements removed; heavy models simplified twice (unique tris 10.4M→5.0M, public/models 1559MB→116MB, 0 failures). Panipuri cart refuses simplification (725k tris, single placement, accepted).
6. **Square particles:** soft-circle sprite added to FX Points materials (steam no longer square blocks).
7. **Decoy Sheru** at cricket pitch removed (duplicate of player).
8. **Resilient loader:** 4 retries + placeholder on failure — one bad fetch no longer bricks boot (user-reported "Failed to fetch" halfway).
9. **White-screen guards:** plain JSON imports (no import-attributes), WebGL failure shows a readable message in the loading bar, context-lost handler, default quality Medium, `?quality=low` URL param.
10. **Integrated-GPU perf pass (user Chrome crash "GPU full"):** normalized-template cache in loader (precise skin-aware bbox once per unique spec — boot 45-90s → ~15s, honest 5-88% progress bar); textures resized 1024→512 (buildings 1024) for all models, disk 122MB→79MB (~¼ VRAM); panipuri (725k tris) + tapri tulsi placements removed (simplify-proof scanned meshes); auto-Low quality when GPU renderer string matches Intel/UHD/Iris/Apple/SwiftShader; spawn frame on Low now 9.4M tris/1250 calls with context alive in headless Chrome. Template-clone bug fixed (circular gltf in userData broke Object3D.clone).

Known limitations: (a) Software-rendered browsers (in-app browser SwiftShader) lose WebGL context under ~12M-tri frames — use real Chrome/Edge with hardware acceleration, Quality Low/Med if slow. (b) No camera collision (camera can clip walls when backing up). (c) Some character models are static T-poses (procedural bob/sway only; only bull + a few have real clips). (d) Shadow camera covers ±95m (world corners unshadowed). (e) Modern-language: `THREE.Clock` deprecation + `KHR_materials_pbrSpecularGlossiness` warnings are harmless (a few materials lose specular-gloss shading).

Status: skeleton verdict table below was the W12 template; director verified districts visually instead of per-row gallery verdicts (gallery page remains for per-asset checks via `?gallery=1&row=N`).

## Method

Director screenshots the gallery built by `src/debug/gallery.js` (`buildGallery`) via `src/main.js` `bootGallery`:

- Overview (exported `GALLERY_CAMERA` = pos `[0,26,34]`, look `[0,0,44]`): `?gallery=1&cam=0,26,34,0,0,44`
- One row at a time (rows 0-9): `?gallery=1&row=<0-9>` - main positions the camera with `galleryCamForRow(row)` unless overridden.
- Explicit camera override (takes precedence over `row`): `?gallery=1&row=<0-9>&cam=<x,y,z,tx,ty,tz>`
- Note on `galleryCamForRow(row)` as specified: `pos = [(row*6)*7 - 40, 14, row*7*7 - 18]` steps (+42x, +49z) per row while `look` (row centre) steps only +7z, so higher rows are framed from far south-east. For a close shot of row `R`, prefer the override `?gallery=1&cam=0,14,<R*7-18>,0,0,<R*7>`.
- Wait for load to finish before screenshotting: assets place sequentially, then main logs `[gallery] {count, failures, rows}` and sets `window.__gameReady = true`. Copy any `failures` relpaths into the table's Notes.
- Match a screenshot cell to a table row by index, not by eyeballing left/right: rows in the table are in `ALL_ASSETS` order (`src/core/registry.js`). For 0-based index `i`: `row = floor(i / 12)`, `col = i % 12`, placed at `x = (col - 5.5) * 7`, `z = row * 7`, `rotYDeg = 35`, registry default size. Grid maths: 12 columns x 7 m spacing, x from -38.5 to 38.5, z from 0 to 63, `rows = ceil(111 / 12) = 10` (last row holds 3 assets).
- Fill verdicts only from the screenshots: `Loads?` yes/no, `Orientation ok?` yes/no, `Scale ok?` yes/no, plus `Notes` (what it actually looks like, wrong facing, giant/tiny, missing parts, console error).

## Asset verdicts

| Asset | Loads? | Orientation ok? | Scale ok? | Notes |
|---|---|---|---|---|
| 01-vehicles/1948_indian_chief_black_hawk.glb |  |  |  |  |
| 01-vehicles/2020_maruti_suzuki_alto_800.glb |  |  |  |  |
| 01-vehicles/2023_volkswagen_id_buzz_gtx.glb |  |  |  |  |
| 01-vehicles/autorikshaw_-_indian_tuk_tuk.glb |  |  |  |  |
| 01-vehicles/excavator.glb |  |  |  |  |
| 01-vehicles/forklift_low_poly.glb |  |  |  |  |
| 01-vehicles/indian__bus.glb |  |  |  |  |
| 01-vehicles/indian_ricksha.glb |  |  |  |  |
| 01-vehicles/indian_truck.glb |  |  |  |  |
| 01-vehicles/indian_trunks.glb |  |  |  |  |
| 01-vehicles/jcb_backhoe_loader.glb |  |  |  |  |
| 01-vehicles/tata_2515.glb |  |  |  |  |
| 02-characters/chibi_indian_child.glb |  |  |  |  |
| 02-characters/free_fire_character_in_indian_look.glb |  |  |  |  |
| 02-characters/indian_bikes_driving_3d_character_model.glb |  |  |  |  |
| 02-characters/indian_character_named_sanjay_t_pose_with_rigged.glb |  |  |  |  |
| 02-characters/indian_farmer.glb |  |  |  |  |
| 02-characters/indian_male_character.glb |  |  |  |  |
| 02-characters/indian_male_metaverse_avatar_in_formal_dress.glb |  |  |  |  |
| 02-characters/indian_man_in_dhoti.glb |  |  |  |  |
| 02-characters/indian_man_rich.glb |  |  |  |  |
| 02-characters/indian_old_village_man.glb |  |  |  |  |
| 02-characters/indian_police_man.glb |  |  |  |  |
| 02-characters/indian_police_officer.glb |  |  |  |  |
| 02-characters/indian_theft_auto_character.glb |  |  |  |  |
| 02-characters/indian_village_character_3d_model_green.glb |  |  |  |  |
| 02-characters/indian_village_man_character_3d_model (1).glb |  |  |  |  |
| 02-characters/indian_village_man_character_3d_model (3).glb |  |  |  |  |
| 02-characters/indian_village_man_character_3d_model (4).glb |  |  |  |  |
| 02-characters/indian_village_man_character_3d_model.glb |  |  |  |  |
| 02-characters/rudra_cartoon_indian_character..glb |  |  |  |  |
| 02-characters/semi_cartoon_-_indian_human_3d_character.glb |  |  |  |  |
| 02-characters/sheru_bhai.glb |  |  |  |  |
| 03-animals/armored_horse.glb |  |  |  |  |
| 03-animals/aurochs.glb |  |  |  |  |
| 03-animals/bull.glb |  |  |  |  |
| 03-animals/goat.glb |  |  |  |  |
| 04-buildings/blue_house.glb |  |  |  |  |
| 04-buildings/indian_house.glb |  |  |  |  |
| 04-buildings/indian_house_-_gameasset.glb |  |  |  |  |
| 04-buildings/indian_house_2_-_game_asset.glb |  |  |  |  |
| 04-buildings/indian_house_old.glb |  |  |  |  |
| 04-buildings/indian_house_with_tank.glb |  |  |  |  |
| 04-buildings/indian_village_house_famous_3d_model.glb |  |  |  |  |
| 04-buildings/old_warehouse.glb |  |  |  |  |
| 04-buildings/small_house.glb |  |  |  |  |
| 04-buildings/south_indian_temple_-_modular_kit.glb |  |  |  |  |
| 04-buildings/three-story_pubg_house.glb |  |  |  |  |
| 04-buildings/urban_house.glb |  |  |  |  |
| 04-buildings/village_house_for_game.glb |  |  |  |  |
| 04-buildings/warehouse_free_low-poly_for_games.glb |  |  |  |  |
| 05-shops-stalls-carts/bhelpuri_shop_by_ajay_indian_local_shop.glb |  |  |  |  |
| 05-shops-stalls-carts/cart_wooden_18_mb.glb |  |  |  |  |
| 05-shops-stalls-carts/common_thela_gaadi.glb |  |  |  |  |
| 05-shops-stalls-carts/glb_file_indian_market_for__hindi_kahaniya.glb |  |  |  |  |
| 05-shops-stalls-carts/ice_cream_thela.glb |  |  |  |  |
| 05-shops-stalls-carts/indian_shop.glb |  |  |  |  |
| 05-shops-stalls-carts/indian_street_shop.glb |  |  |  |  |
| 05-shops-stalls-carts/indian_village_kirana_shop__game-ready_3d_asset.glb |  |  |  |  |
| 05-shops-stalls-carts/low_poly_shop.glb |  |  |  |  |
| 05-shops-stalls-carts/paan_ki_dukan__indian_shop.glb |  |  |  |  |
| 05-shops-stalls-carts/panipuri_cart_indian_appetizers.glb |  |  |  |  |
| 06-furniture-interior/banquette.glb |  |  |  |  |
| 06-furniture-interior/chair (1).glb |  |  |  |  |
| 06-furniture-interior/chair.glb |  |  |  |  |
| 06-furniture-interior/hidden_town_in_3d_-_wooden_stool.glb |  |  |  |  |
| 06-furniture-interior/indian_furniture.glb |  |  |  |  |
| 06-furniture-interior/monobloc_plastic_garden_chair.glb |  |  |  |  |
| 06-furniture-interior/old_bed.glb |  |  |  |  |
| 06-furniture-interior/old_blue_wardrobe.glb |  |  |  |  |
| 06-furniture-interior/old_table.glb |  |  |  |  |
| 06-furniture-interior/old_wooden_chair_low-poly.glb |  |  |  |  |
| 06-furniture-interior/painted_folk_cupboard_low_cabinet.glb |  |  |  |  |
| 06-furniture-interior/rocking_chair.glb |  |  |  |  |
| 06-furniture-interior/simple_table_set.glb |  |  |  |  |
| 06-furniture-interior/stylised_old_cabinet_-_game_readyfree_download.glb |  |  |  |  |
| 06-furniture-interior/table_mirror_wooden_metallic.glb |  |  |  |  |
| 06-furniture-interior/table_wall_stand.glb |  |  |  |  |
| 06-furniture-interior/warehouse_assets.glb |  |  |  |  |
| 07-street-props/barrel.glb |  |  |  |  |
| 07-street-props/electric_pole (1).glb |  |  |  |  |
| 07-street-props/electric_pole.glb |  |  |  |  |
| 07-street-props/electrical_wiring.glb |  |  |  |  |
| 07-street-props/indian_wall_for_hindi_kahaniya.glb |  |  |  |  |
| 07-street-props/metal_park_bench.glb |  |  |  |  |
| 07-street-props/old_rusty_bucket.glb |  |  |  |  |
| 07-street-props/old_tires_-_dirt_low_poly.glb |  |  |  |  |
| 07-street-props/park_dustin.glb |  |  |  |  |
| 07-street-props/salon_sign_3d.glb |  |  |  |  |
| 07-street-props/t_-_bollard.glb |  |  |  |  |
| 07-street-props/water_dispenser.glb |  |  |  |  |
| 07-street-props/wooden_electric_pole.glb |  |  |  |  |
| 08-nature-plants/kelapa_ijo_green_coconut.glb |  |  |  |  |
| 08-nature-plants/mango_tree.glb |  |  |  |  |
| 08-nature-plants/realistic_palm_tree_2_free.glb |  |  |  |  |
| 08-nature-plants/tulsi.glb |  |  |  |  |
| 09-railway/indian_railway_lhb_coach.glb |  |  |  |  |
| 09-railway/indian_railway_station_building_game-ready.glb |  |  |  |  |
| 09-railway/indian_railway_station_platform.glb |  |  |  |  |
| 09-railway/indian_railway_track_terrain_modular.glb |  |  |  |  |
| 10-culture-sports-props/an_indian_pot_with_traditional_design.glb |  |  |  |  |
| 10-culture-sports-props/bihu_dhol.glb |  |  |  |  |
| 10-culture-sports-props/carrom.glb |  |  |  |  |
| 10-culture-sports-props/cricket_ball_sports..glb |  |  |  |  |
| 10-culture-sports-props/cricket_bat.glb |  |  |  |  |
| 10-culture-sports-props/indian_sport_cricket_goalwicket.obj.glb |  |  |  |  |
| 10-culture-sports-props/indian_tea_kettle.glb |  |  |  |  |
| 10-culture-sports-props/kalsi.glb |  |  |  |  |
| 10-culture-sports-props/shiva_lingam.glb |  |  |  |  |
| 10-culture-sports-props/traditional_wedding_stage_decoration.glb |  |  |  |  |
| 11-environments-scenes/indian_bike_driving_3d_map.glb |  |  |  |  |

## Known risks

- **sheru_bhai identity** - `02-characters/sheru_bhai.glb`: verify the hero reads as Sheru Bhai (silhouette/face/outfit) in the gallery grid.
- **indian_trunks trucks** - `01-vehicles/indian_trunks.glb`: verify it reads as a truck and check facing/scale against the other trucks.
- **kalsi** - `10-culture-sports-props/kalsi.glb`: verify what it reads as at registry size, and its orientation/scale.
- **electric_pole (1) scale** - `07-street-props/electric_pole (1).glb`: compare directly against `07-street-props/electric_pole.glb` in the same pass.
- **wedding stage orientation** - `10-culture-sports-props/traditional_wedding_stage_decoration.glb`: verify which way the stage/front faces.
- **city map backdrop perf** - `11-environments-scenes/indian_bike_driving_3d_map.glb`: verify frame cost when used as the large backdrop, not just in the gallery grid.

## v4 gameplay QA - full automated playthrough (real Chrome headless, D3D11 ANGLE)

`tools/qa-fullrun.mjs` plays the whole chapter with real key presses (E talk/enter, F punch, H honk,
Tab phone, W throttle) and asserts state after every step. Latest results:

- Production build (http://localhost:4173): ALL PASSED - 181 checks
- Dev server (http://localhost:5173): ALL PASSED - 181 checks
- No uncaught page errors or console errors (result JSON: qa-shots/qa-fullrun-*-result.json)

Covered end to end: fresh menu -> M1 (talk, 3 clues, thief chase catch, outro card) -> M2 chai
delivery -> M3 (real honk clears cows, 5 laddoos) -> mid-mission reload and Continue (resumes the
exact step without intro) -> M4 (warehouse 3-goon brawl and Tiger boss defeated with real F
punches, mid-fight reload/Continue) -> M5 (race: on-foot gates ignored, fail screen + Respawn,
mount Basanti with E and drive 8 gates) -> M6 (ghat -> wedding front, 4-goon brawl, Pandit talk)
-> chapter-end card -> Free Roam delivery job -> SheruPhone replay of M1 -> pause/quit/Continue
-> New Game reset and reload.

Bugs found and fixed by this pass:
1. Fight objectives never completed: hidden "parked" goons still counted as alive, so a 3-goon
   fight waited on the hidden 4th. Parked goons are now marked down (crowd.js spawnGoons).
2. Basanti was parked nose-first 1.4m from the bhelpuri stall collider - W built speed but the
   bike could not move. Re-parked facing the open chowk.
3. Replays replayed the mission intro dialogue; intros are now skipped for replays.
4. The objective panel kept stale job text after a free-roam job ended; it now returns to
   the Free Roam objective.
