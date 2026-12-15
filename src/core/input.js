// Unified keyboard/mouse/touch input. Main calls initInput(canvas) once
// and clearFrameEdges() at the END of every frame.
export const Input = {
  axisX: 0, axisZ: 0,          // strafe right+, forward+
  sprint: false,
  pressedJump: false, pressedInteract: false, pressedPunch: false,
  pressedSpecial: false, pressedHonk: false, pressedPhone: false, pressedDialogueNext: false,
  lookDX: 0, lookDY: 0, zoomDelta: 0,
  touch: { x: 0, z: 0, active: false },
  down: new Set(),
};

const EDGE = {
  Space: 'pressedJump', KeyE: 'pressedInteract', KeyF: 'pressedPunch',
  KeyQ: 'pressedSpecial', KeyH: 'pressedHonk', Tab: 'pressedPhone',
  KeyM: null, Enter: 'pressedDialogueNext',
};

function recomputeAxis() {
  const k = Input.down;
  let x = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
  let z = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
  if (Input.touch.active) { x = Input.touch.x; z = Input.touch.z; }
  Input.axisX = x; Input.axisZ = z;
  Input.sprint = k.has('ShiftLeft') || k.has('ShiftRight');
}

export function initInput(canvas) {
  recomputeAxis();
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Tab') e.preventDefault();
    if (!e.repeat) {
      const f = EDGE[e.code];
      if (f) Input[f] = true;
      if (e.code === 'KeyM') import('./state.js').then((s) => s.emit('toggle-mute'));
    }
    Input.down.add(e.code); recomputeAxis();
  });
  window.addEventListener('keyup', (e) => { Input.down.delete(e.code); recomputeAxis(); });
  window.addEventListener('blur', () => { Input.down.clear(); recomputeAxis(); });

  let dragging = false, moved = 0, downT = 0, lastX = 0, lastY = 0;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true; moved = 0; downT = performance.now(); lastX = e.clientX; lastY = e.clientY;
    canvas.setPointerCapture?.(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY; moved += Math.abs(dx) + Math.abs(dy);
    Input.lookDX += dx; Input.lookDY += dy;
  });
  canvas.addEventListener('pointerup', (e) => {
    dragging = false;
    if (moved < 6 && performance.now() - downT < 350 && e.pointerType !== 'touch') {
      Input.pressedPunch = true; Input.pressedDialogueNext = true;
    }
    if (moved < 6) Input.pressedDialogueNext = true;
  });
  canvas.addEventListener('wheel', (e) => { Input.zoomDelta += e.deltaY; }, { passive: true });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
}

export function clearFrameEdges() {
  Input.pressedJump = Input.pressedInteract = Input.pressedPunch = false;
  Input.pressedSpecial = Input.pressedHonk = Input.pressedPhone = Input.pressedDialogueNext = false;
  Input.lookDX = 0; Input.lookDY = 0; Input.zoomDelta = 0;
}
// Touch buttons (hud.js) call this to queue an edge for the next update.
export function queueEdge(field) { if (field in Input) Input[field] = true; }
