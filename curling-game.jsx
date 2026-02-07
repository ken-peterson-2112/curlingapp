import React, { useState, useRef, useEffect, useCallback } from 'react';

/*
 * REAL CURLING SHEET — full scale
 * 150ft × 15.583ft, mapped at 23.1 px/ft horizontally
 * World: 360px wide × 3465px tall (Y=0 at far backboard, increases downward)
 * Viewport: 360×700px window that follows the stone
 * Camera zooms in near the house for precision sweeping
 *
 * Target: stone travels hack→house in 13-16 seconds (real curling timing)
 */

// === SCALE ===
const SHEET_WIDTH_FT = 15.583;
const SHEET_LENGTH_FT = 150;
const PX_PER_FT = 360 / SHEET_WIDTH_FT; // ~23.1

const WORLD_W = 360;
const WORLD_H = Math.round(SHEET_LENGTH_FT * PX_PER_FT); // 3465
const VP_W = 360;
const VP_H = 700;
const CENTER_X = WORLD_W / 2; // 180

// === LINE POSITIONS (Y=0 at far backboard, +Y downward toward delivery) ===
// From spec: far_backboard=132ft from near_tee, origin at near_tee
// Remapping: Y=0 is far backboard (top), Y=WORLD_H is near backboard (bottom)
const y = (ftFromNearTee) => Math.round((132 - ftFromNearTee) * PX_PER_FT);

const FAR_BACKBOARD_Y = y(132);   // 0
const FAR_HACKS_Y     = y(126);   // 139
const FAR_BACK_LINE_Y = y(120);   // 277
const FAR_TEE_Y       = y(114);   // 416
const FAR_HOG_LINE_Y  = y(93);    // 901
const NEAR_HOG_LINE_Y = y(21);    // 2564
const NEAR_TEE_Y      = y(0);     // 3049
const NEAR_BACK_LINE_Y= y(-6);    // 3188
const NEAR_HACKS_Y    = y(-12);   // 3326
const NEAR_BACKBOARD_Y= y(-18);   // 3465

// === HOUSE (far end — target) ===
const RING_RADII = [0.5, 2.0, 4.0, 6.0].map(r => Math.round(r * PX_PER_FT));
const STONE_RADIUS = Math.round(0.47 * PX_PER_FT); // ~11px

// === RING COLORS (index 0=button, 3=12-foot) ===
const RING_STYLES = [
  { fill: '#ffffff', stroke: '#e5e7eb' },   // button — white
  { fill: '#ef4444', stroke: '#dc2626' },   // 4-foot — red
  { fill: '#ffffff', stroke: '#e5e7eb' },   // 8-foot — white
  { fill: '#3b82f6', stroke: '#2563eb' },   // 12-foot — blue
];

// === PHYSICS (calibrated for 13-16s travel over ~126ft / 2910px) ===
const MIN_VELOCITY = 0.06;
const DECEL_HIGH_SPEED = 0.006;  // px/frame² at high speed
const DECEL_LOW_SPEED  = 0.012;  // px/frame² at low speed
const DECEL_SPEED_BOUNDARY = 5;
const VELOCITY_SCALE = 0.5;      // power → initial speed

// Curl — heading rotation model
// Instead of adding lateral velocity, we rotate the velocity vector.
// The rotation rate (rad/frame) is inversely proportional to speed,
// giving the characteristic "hockey stick" path: nearly straight at
// high speed, curling sharply only as the stone decelerates near the house.
// Total lateral displacement for a draw: ~2-4ft (~46-92px).
const CURL_VARIANCE = 0.3;
const CURL_BASE_ROTATION = 0.000035; // base rotation rate (rad/frame) — subtle
const CURL_SPEED_THRESHOLD = 0.3;    // below this speed, no curl (stone nearly stopped)
const CURL_EXPONENT = 1.3;           // gentler hockey-stick curve

// Sweeping
const SWEEP_DECEL_REDUCTION = 0.35;
const SWEEP_CURL_REDUCTION = 0.6;
const SWEEP_DECAY = 0.92;
const SWEEP_TAP_BOOST = 0.35;

// === CAMERA ===
const CAM_LERP = 0.06;
const ZOOM_LERP = 0.03;
const MIN_ZOOM = 1.0;
const MAX_ZOOM = 1.6;

const CurlingGame = () => {
  const [stones, setStones] = useState([]);
  const [removedStones, setRemovedStones] = useState([]);
  const [isAiming, setIsAiming] = useState(false);
  const [aimStart, setAimStart] = useState(null);
  const [aimEnd, setAimEnd] = useState(null);
  const [turn, setTurn] = useState('red');
  const [redStones, setRedStones] = useState(4);
  const [yellowStones, setYellowStones] = useState(4);
  const [gamePhase, setGamePhase] = useState('aim');
  const [scores, setScores] = useState({ red: 0, yellow: 0 });
  const [message, setMessage] = useState('Select turn, then swipe!');
  const [sweepIntensity, setSweepIntensity] = useState(0);
  const [sweepTaps, setSweepTaps] = useState(0);
  const [selectedTurn, setSelectedTurn] = useState('inturn');
  const [cameraState, setCameraState] = useState({ x: CENTER_X, y: NEAR_HACKS_Y, zoom: 1.0 });

  const animationRef = useRef(null);
  const vpRef = useRef(null);
  const sweepRef = useRef(0);
  const activeStoneRef = useRef(null);
  const camRef = useRef({ x: CENTER_X, y: NEAR_HACKS_Y, zoom: 1.0, targetX: CENTER_X, targetY: NEAR_HACKS_Y, targetZoom: 1.0 });

  const calculateScore = useCallback((allStones) => {
    if (allStones.length === 0) return { red: 0, yellow: 0, closest: null };
    const distances = allStones.map(s => ({
      color: s.color,
      distance: Math.hypot(s.x - CENTER_X, s.y - FAR_TEE_Y)
    })).filter(s => s.distance <= RING_RADII[3] + STONE_RADIUS);

    if (distances.length === 0) return { red: 0, yellow: 0, closest: null };
    distances.sort((a, b) => a.distance - b.distance);
    const cc = distances[0].color;
    let score = 0;
    for (const s of distances) { if (s.color === cc) score++; else break; }
    return { red: cc === 'red' ? score : 0, yellow: cc === 'yellow' ? score : 0, closest: cc };
  }, []);

  const updatePhysics = useCallback(() => {
    const sweep = sweepRef.current;

    setStones(prev => {
      let ns = prev.map(s => ({ ...s }));

      for (let i = 0; i < ns.length; i++) {
        const s = ns[i];
        if (s.outOfPlay) continue;
        const speed = Math.hypot(s.vx, s.vy);
        if (speed < MIN_VELOCITY) { s.vx = 0; s.vy = 0; continue; }

        const isActive = s.id === activeStoneRef.current;
        const sr = Math.min(speed / DECEL_SPEED_BOUNDARY, 1);
        let decel = DECEL_LOW_SPEED + (DECEL_HIGH_SPEED - DECEL_LOW_SPEED) * sr;
        if (isActive && sweep > 0) decel *= (1 - SWEEP_DECEL_REDUCTION * sweep);

        const dx = s.vx / speed, dy = s.vy / speed;
        const ns2 = Math.max(0, speed - decel);
        s.vx = dx * ns2; s.vy = dy * ns2;

        // Curl — rotate velocity heading
        // Rotation rate inversely proportional to speed^exponent
        // At high speed: almost zero rotation (straight path)
        // At low speed: rapid rotation (sharp curl near house)
        // But total lateral displacement stays bounded because speed is low
        if (s.curlDirection && s.curlStrength && speed > CURL_SPEED_THRESHOLD) {
          // Reference speed: initial throw speed. Curl increases as speed drops below this.
          const refSpeed = s.initialSpeed || 10;
          const speedRatio = Math.min(speed / refSpeed, 1.0);
          // Inverse power law: rotation = base * (1/speedRatio)^exponent
          // Clamped so it doesn't explode at very low speeds
          const rotationRate = s.curlStrength * Math.pow(1.0 / Math.max(speedRatio, 0.05), CURL_EXPONENT);

          let sweepCurlMod = 1.0;
          if (isActive && sweep > 0) sweepCurlMod = 1.0 - ((1.0 - SWEEP_CURL_REDUCTION) * sweep);

          const angle = rotationRate * s.curlDirection * sweepCurlMod;
          // Rotate velocity vector
          const cos = Math.cos(angle), sin = Math.sin(angle);
          const nvx = s.vx * cos - s.vy * sin;
          const nvy = s.vx * sin + s.vy * cos;
          s.vx = nvx;
          s.vy = nvy;
        }

        s.x += s.vx; s.y += s.vy;

        // Spin — proportional to current speed (decelerates naturally)
        if (s.spinRate && s.initialSpeed) {
          const speedFrac = speed / s.initialSpeed;
          s.spinAngle = (s.spinAngle || 0) + s.spinRate * speedFrac;
        }

        // Boundaries — sidelines and back line remove from play instantly
        const SIDE_INNER_L = 3 + STONE_RADIUS;
        const SIDE_INNER_R = WORLD_W - 3 - STONE_RADIUS;
        if (s.x < SIDE_INNER_L || s.x > SIDE_INNER_R) {
          s.outOfPlay = true;
        }
        // Past far back line (behind the house)
        if (s.y < FAR_BACK_LINE_Y - STONE_RADIUS) { s.outOfPlay = true; }
        // Didn't reach far hog line and stopped
        if (s.y > FAR_HOG_LINE_Y && speed < 0.3) { s.outOfPlay = true; }
      }

      // Collisions
      for (let i = 0; i < ns.length; i++) {
        for (let j = i + 1; j < ns.length; j++) {
          if (ns[i].outOfPlay || ns[j].outOfPlay) continue;
          const s1 = ns[i], s2 = ns[j];
          const ddx = s2.x - s1.x, ddy = s2.y - s1.y;
          const dist = Math.hypot(ddx, ddy);
          if (dist < STONE_RADIUS * 2 && dist > 0) {
            const nx = ddx / dist, ny = ddy / dist;
            const dvn = (s1.vx - s2.vx) * nx + (s1.vy - s2.vy) * ny;
            if (dvn > 0) {
              ns[i] = { ...s1, vx: s1.vx - dvn * nx * 0.9, vy: s1.vy - dvn * ny * 0.9 };
              ns[j] = { ...s2, vx: s2.vx + dvn * nx * 0.9, vy: s2.vy + dvn * ny * 0.9 };
            }
            const ov = STONE_RADIUS * 2 - dist;
            ns[i].x -= ov * nx * 0.5; ns[i].y -= ov * ny * 0.5;
            ns[j].x += ov * nx * 0.5; ns[j].y += ov * ny * 0.5;
          }
        }
      }

      // Check if all IN-PLAY stones have stopped
      const inPlay = ns.filter(s => !s.outOfPlay);
      const anyMoving = inPlay.some(s => Math.hypot(s.vx, s.vy) >= MIN_VELOCITY);
      const wasMoving = prev.some(s => Math.hypot(s.vx || 0, s.vy || 0) >= MIN_VELOCITY);

      if (!anyMoving && wasMoving) {
        setTimeout(() => {
          const active = ns.filter(s => !s.outOfPlay);
          const es = calculateScore(active);
          activeStoneRef.current = null;
          sweepRef.current = 0;
          setSweepIntensity(0); setSweepTaps(0);

          // Pan camera to show centred house view
          camRef.current.targetX = CENTER_X;
          camRef.current.targetY = FAR_TEE_Y;
          // Zoom out enough to show the full house plus some context
          camRef.current.targetZoom = 1.15;

          if (redStones === 0 && yellowStones === 0) {
            setGamePhase('scored');
            setScores(p => ({ red: p.red + es.red, yellow: p.yellow + es.yellow }));
            setMessage(`End over! ${es.closest ? es.closest.toUpperCase() + ' scores ' + (es.red || es.yellow) : 'Blank end'}`);
          } else {
            setTurn(t => t === 'red' ? 'yellow' : 'red');
            setGamePhase('aim');
            setMessage(`${turn === 'red' ? 'Yellow' : 'Red'}'s turn`);
          }
        }, 500);
      }

      // Collect removed stones for graveyard display
      const newlyRemoved = ns.filter(s => s.outOfPlay);
      if (newlyRemoved.length > 0) {
        setRemovedStones(prev => [...prev, ...newlyRemoved.map(s => ({ color: s.color, id: s.id }))]);
      }

      return ns.filter(s => !s.outOfPlay);
    });

    // Sweep decay
    sweepRef.current *= SWEEP_DECAY;
    if (sweepRef.current < 0.01) sweepRef.current = 0;
    setSweepIntensity(sweepRef.current);
  }, [turn, redStones, yellowStones, calculateScore]);

  // Camera update
  const updateCamera = useCallback(() => {
    const cam = camRef.current;
    cam.x += (cam.targetX - cam.x) * CAM_LERP;
    cam.y += (cam.targetY - cam.y) * CAM_LERP;
    cam.zoom += (cam.targetZoom - cam.zoom) * ZOOM_LERP;

    // Clamp camera so viewport stays within world
    const halfVPY = VP_H / (2 * cam.zoom);
    cam.y = Math.max(halfVPY, Math.min(WORLD_H - halfVPY, cam.y));

    const halfVPX = VP_W / (2 * cam.zoom);
    cam.x = Math.max(halfVPX, Math.min(WORLD_W - halfVPX, cam.x));

    setCameraState({ x: cam.x, y: cam.y, zoom: cam.zoom });
  }, []);

  // Main loop
  useEffect(() => {
    const loop = () => {
      if (gamePhase === 'sliding') updatePhysics();

      // Update camera target
      const cam = camRef.current;
      if (gamePhase === 'aim') {
        cam.targetX = CENTER_X;
        cam.targetY = NEAR_HACKS_Y - 50;
        cam.targetZoom = 1.0;
      } else if (gamePhase === 'sliding') {
        const active = activeStoneRef.current;
        // Find active stone position from latest state
        setStones(cur => {
          const s = cur.find(st => st.id === active);
          if (s) {
            cam.targetX = s.x;
            cam.targetY = s.y;
            // Start zoom just past near hog line for a long gradual ramp
            const ZOOM_START_Y = NEAR_HOG_LINE_Y - 200; // just past near hog
            if (s.y > ZOOM_START_Y) {
              cam.targetZoom = MIN_ZOOM;
            } else if (s.y < FAR_TEE_Y) {
              cam.targetZoom = MAX_ZOOM;
            } else {
              const t = 1 - (s.y - FAR_TEE_Y) / (ZOOM_START_Y - FAR_TEE_Y);
              cam.targetZoom = MIN_ZOOM + (MAX_ZOOM - MIN_ZOOM) * t;
            }
          }
          return cur; // don't mutate
        });
      }

      updateCamera();
      animationRef.current = requestAnimationFrame(loop);
    };
    animationRef.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(animationRef.current);
  }, [gamePhase, updatePhysics, updateCamera]);

  const getTouch = (e) => {
    const rect = vpRef.current.getBoundingClientRect();
    const touch = e.touches?.[0] || e.changedTouches?.[0] || e;
    return { x: touch.clientX - rect.left, y: touch.clientY - rect.top };
  };

  const handleStart = (e) => {
    e.preventDefault();

    if (gamePhase === 'sliding') {
      sweepRef.current = Math.min(sweepRef.current + SWEEP_TAP_BOOST, 1.0);
      setSweepIntensity(sweepRef.current);
      setSweepTaps(p => p + 1);
      return;
    }

    if (gamePhase !== 'aim') return;
    const pos = getTouch(e);
    if (pos.y > VP_H - 200) {
      setIsAiming(true); setAimStart(pos); setAimEnd(pos);
    }
  };

  const handleMove = (e) => { if (!isAiming) return; e.preventDefault(); setAimEnd(getTouch(e)); };

  const handleEnd = (e) => {
    if (!isAiming || !aimStart) return;
    e.preventDefault();
    const end = getTouch(e);
    const ddx = aimStart.x - end.x, ddy = aimStart.y - end.y;
    const rawPower = Math.hypot(ddx, ddy) / 8;

    if (rawPower > 1.5) {
      const angle = Math.atan2(ddy, ddx);
      // Compress power into playable range
      // Min ~11 (guard, lands short of house), max ~15 (firm takeout)
      const power = 11 + Math.min(rawPower / 20, 1) * 4;
      const speed = power * VELOCITY_SCALE;
      const vx = Math.cos(angle) * speed * 0.08;
      const vy = -Math.abs(Math.sin(angle) * speed);

      const curlDir = selectedTurn === 'inturn' ? 1 : -1;
      const curlStr = CURL_BASE_ROTATION * (1 + (Math.random() * 2 - 1) * CURL_VARIANCE);
      const initialSpeed = Math.hypot(vx, vy);
      // Spin rate: 3-5 total rotations over the full slide (13-16s)
      // At 60fps, ~900 frames. 4 rotations = 8π rad / 900 frames ≈ 0.028 rad/frame at full speed
      const totalRotations = 3 + Math.random() * 2; // 3-5 rotations
      const spinRate = curlDir * totalRotations * (2 * Math.PI) / 900; // rad/frame at full speed

      const id = Date.now();
      setStones(p => [...p, {
        id, x: CENTER_X, y: NEAR_HACKS_Y, vx, vy, curlDirection: curlDir, curlStrength: curlStr,
        initialSpeed, spinRate, spinAngle: 0, color: turn
      }]);

      activeStoneRef.current = id;
      sweepRef.current = 0;
      setSweepIntensity(0); setSweepTaps(0);
      setGamePhase('sliding');
      setMessage('🧹 TAP to sweep!');
      if (turn === 'red') setRedStones(p => p - 1); else setYellowStones(p => p - 1);
    }
    setIsAiming(false); setAimStart(null); setAimEnd(null);
  };

  const resetGame = () => {
    setStones([]); setRemovedStones([]); setRedStones(4); setYellowStones(4); setTurn('red');
    setGamePhase('aim'); setScores({ red: 0, yellow: 0 }); setMessage('Select turn, then swipe!');
    setSweepIntensity(0); sweepRef.current = 0; activeStoneRef.current = null; setSweepTaps(0);
    camRef.current = { x: CENTER_X, y: NEAR_HACKS_Y, zoom: 1.0, targetX: CENTER_X, targetY: NEAR_HACKS_Y, targetZoom: 1.0 };
  };

  const currentScore = calculateScore(stones);
  const { x: camX, y: camY, zoom } = cameraState;

  // Camera transform: position world so (camX, camY) is centered in viewport
  const worldStyle = {
    position: 'absolute',
    width: WORLD_W,
    height: WORLD_H,
    transformOrigin: '0 0',
    transform: `scale(${zoom})`,
    left: VP_W / 2 - camX * zoom,
    top: VP_H / 2 - camY * zoom,
  };

  return (
    <div className="flex flex-col items-center bg-gray-900 min-h-screen p-2 select-none">
      {/* Scoreboard */}
      <div className="flex justify-between w-full max-w-sm mb-2 text-white">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-full bg-red-500 border-2 border-red-300" />
          <span className="font-bold">{scores.red}</span>
          <span className="text-xs text-gray-400">({redStones} left)</span>
        </div>
        <div className="text-center text-sm font-medium">{message}</div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-400">({yellowStones} left)</span>
          <span className="font-bold">{scores.yellow}</span>
          <div className="w-6 h-6 rounded-full bg-yellow-400 border-2 border-yellow-200" />
        </div>
      </div>

      {/* Sweep Meter */}
      {gamePhase === 'sliding' && (
        <div className="w-full max-w-sm mb-2">
          <div className="flex items-center gap-2 text-xs text-gray-300 mb-1">
            <span>🧹</span>
            <div className="flex-1 h-3 bg-gray-700 rounded-full overflow-hidden">
              <div className="h-full rounded-full transition-all duration-75" style={{
                width: `${sweepIntensity * 100}%`,
                background: sweepIntensity > 0.6 ? 'linear-gradient(90deg, #f97316, #ef4444)'
                  : sweepIntensity > 0.3 ? 'linear-gradient(90deg, #eab308, #f97316)'
                  : 'linear-gradient(90deg, #22c55e, #eab308)'
              }} />
            </div>
            <span className="font-mono w-8 text-right">{sweepTaps}</span>
          </div>
          <div className="flex justify-between text-gray-500" style={{ fontSize: 10 }}>
            <span>Straighter · Further</span><span>Tap anywhere!</span>
          </div>
        </div>
      )}

      {/* Viewport */}
      <div ref={vpRef}
        className="relative rounded-lg overflow-hidden touch-none"
        style={{ width: VP_W, height: VP_H, background: '#1e3a5f' }}
        onTouchStart={handleStart} onTouchMove={handleMove} onTouchEnd={handleEnd}
        onMouseDown={handleStart} onMouseMove={isAiming ? handleMove : undefined} onMouseUp={handleEnd}
      >
        {/* World container */}
        <div style={worldStyle}>
          {/* Ice surface */}
          <div className="absolute" style={{ left: 3, right: 3, top: 0, bottom: 0, background: 'linear-gradient(180deg, #bfdbfe 0%, #dbeafe 20%, #e0effe 50%, #dbeafe 80%, #bfdbfe 100%)' }} />

          {/* Ice pebble texture */}
          {Array.from({ length: Math.ceil(WORLD_H / 40) }).map((_, i) => (
            <div key={`t-${i}`} className="absolute" style={{ left: 3, right: 3, top: i * 40, height: 1, background: 'rgba(255,255,255,0.2)' }} />
          ))}

          {/* Side boards */}
          <div className="absolute" style={{ left: 0, top: 0, width: 3, height: WORLD_H, background: 'linear-gradient(180deg, #475569, #64748b, #475569)' }} />
          <div className="absolute" style={{ right: 0, top: 0, width: 3, height: WORLD_H, background: 'linear-gradient(180deg, #475569, #64748b, #475569)' }} />

          {/* Center line (full length) */}
          <div className="absolute" style={{ left: CENTER_X - 0.5, width: 1, top: FAR_BACKBOARD_Y, height: NEAR_BACKBOARD_Y - FAR_BACKBOARD_Y, backgroundColor: '#64748b', opacity: 0.15 }} />

          {/* === FAR END (target house) === */}
          {/* Far backboard */}
          <div className="absolute" style={{ left: 0, right: 0, top: FAR_BACKBOARD_Y, height: 4, background: '#475569' }} />

          {/* Graveyard — removed stones displayed behind backboard, 4x2 per color */}
          {(() => {
            const redRemoved = removedStones.filter(s => s.color === 'red');
            const yellowRemoved = removedStones.filter(s => s.color === 'yellow');
            const sd = STONE_RADIUS * 2 + 4; // spacing
            const graveyardY = FAR_BACKBOARD_Y - sd - 8; // above backboard
            return (
              <>
                {redRemoved.map((s, i) => {
                  const col = i % 4;
                  const row = Math.floor(i / 4);
                  const gx = 20 + col * sd;
                  const gy = graveyardY - row * sd;
                  return (
                    <div key={`gr-${s.id}`} className="absolute rounded-full" style={{
                      width: STONE_RADIUS * 2, height: STONE_RADIUS * 2,
                      left: gx - STONE_RADIUS, top: gy - STONE_RADIUS,
                      backgroundColor: '#ef4444', opacity: 0.45,
                      border: '1.5px solid #fca5a5',
                    }} />
                  );
                })}
                {yellowRemoved.map((s, i) => {
                  const col = i % 4;
                  const row = Math.floor(i / 4);
                  const gx = WORLD_W - 20 - (3 - col) * sd;
                  const gy = graveyardY - row * sd;
                  return (
                    <div key={`gy-${s.id}`} className="absolute rounded-full" style={{
                      width: STONE_RADIUS * 2, height: STONE_RADIUS * 2,
                      left: gx - STONE_RADIUS, top: gy - STONE_RADIUS,
                      backgroundColor: '#facc15', opacity: 0.45,
                      border: '1.5px solid #fef08a',
                    }} />
                  );
                })}
              </>
            );
          })()}

          {/* Far back line */}
          <div className="absolute" style={{ left: 3, right: 3, top: FAR_BACK_LINE_Y, height: 1.5, backgroundColor: '#374151', opacity: 0.5 }} />

          {/* Far house rings (outermost first) */}
          {[...RING_RADII].reverse().map((r, i) => {
            const ci = 3 - i;
            return (
              <div key={`fr-${i}`} className="absolute rounded-full" style={{
                width: r * 2, height: r * 2,
                left: CENTER_X - r, top: FAR_TEE_Y - r,
                backgroundColor: RING_STYLES[ci].fill,
                border: `2px solid ${RING_STYLES[ci].stroke}`,
                opacity: 0.8
              }} />
            );
          })}

          {/* Far tee line */}
          <div className="absolute" style={{ left: CENTER_X - RING_RADII[3], width: RING_RADII[3] * 2, top: FAR_TEE_Y - 0.5, height: 1, backgroundColor: '#374151', opacity: 0.3 }} />

          {/* Far button dot */}
          <div className="absolute rounded-full bg-white" style={{ width: 6, height: 6, left: CENTER_X - 3, top: FAR_TEE_Y - 3, border: '1px solid #d1d5db' }} />

          {/* Far hog line (thick red) */}
          <div className="absolute" style={{ left: 3, right: 3, top: FAR_HOG_LINE_Y - 3, height: 7, backgroundColor: '#ef4444', opacity: 0.65, borderRadius: 1 }} />
          <span className="absolute" style={{ fontSize: 9, left: 8, top: FAR_HOG_LINE_Y + 7, color: '#ef4444', opacity: 0.4, fontWeight: 700 }}>HOG</span>

          {/* === NEAR END (delivery) === */}
          {/* Near hog line */}
          <div className="absolute" style={{ left: 3, right: 3, top: NEAR_HOG_LINE_Y - 3, height: 7, backgroundColor: '#ef4444', opacity: 0.65, borderRadius: 1 }} />
          <span className="absolute" style={{ fontSize: 9, left: 8, top: NEAR_HOG_LINE_Y - 14, color: '#ef4444', opacity: 0.4, fontWeight: 700 }}>HOG</span>

          {/* Near house rings (for visual reference) */}
          {[...RING_RADII].reverse().map((r, i) => {
            const ci = 3 - i;
            return (
              <div key={`nr-${i}`} className="absolute rounded-full" style={{
                width: r * 2, height: r * 2,
                left: CENTER_X - r, top: NEAR_TEE_Y - r,
                backgroundColor: RING_STYLES[ci].fill,
                border: `2px solid ${RING_STYLES[ci].stroke}`,
                opacity: 0.35
              }} />
            );
          })}

          {/* Near tee line */}
          <div className="absolute" style={{ left: CENTER_X - RING_RADII[3], width: RING_RADII[3] * 2, top: NEAR_TEE_Y - 0.5, height: 1, backgroundColor: '#374151', opacity: 0.15 }} />

          {/* Near back line */}
          <div className="absolute" style={{ left: 3, right: 3, top: NEAR_BACK_LINE_Y, height: 1.5, backgroundColor: '#374151', opacity: 0.3 }} />

          {/* Near backboard */}
          <div className="absolute" style={{ left: 0, right: 0, top: NEAR_BACKBOARD_Y - 4, height: 4, background: '#475569' }} />

          {/* Hack */}
          <div className="absolute bg-gray-500 rounded" style={{
            width: Math.round(0.5 * PX_PER_FT), height: 12,
            left: CENTER_X - Math.round(0.25 * PX_PER_FT), top: NEAR_HACKS_Y - 6, opacity: 0.6
          }} />
          <div className="absolute bg-gray-400 rounded" style={{
            width: Math.round(1.8 * PX_PER_FT), height: 4,
            left: CENTER_X - Math.round(0.9 * PX_PER_FT), top: NEAR_HACKS_Y - 1, opacity: 0.2
          }} />

          {/* Sweep glow around active stone */}
          {gamePhase === 'sliding' && sweepIntensity > 0.05 && stones.map(s => {
            if (s.id !== activeStoneRef.current) return null;
            return (
              <div key="sweep-glow" className="absolute rounded-full pointer-events-none" style={{
                width: STONE_RADIUS * 2 + 14 + sweepIntensity * 12,
                height: STONE_RADIUS * 2 + 14 + sweepIntensity * 12,
                left: s.x - STONE_RADIUS - 7 - sweepIntensity * 6,
                top: s.y - STONE_RADIUS - 7 - sweepIntensity * 6,
                border: `2px solid rgba(255,255,255,${sweepIntensity * 0.7})`,
                boxShadow: `0 0 ${sweepIntensity * 14}px rgba(255,200,50,${sweepIntensity * 0.5})`,
                transition: 'all 0.08s ease-out'
              }} />
            );
          })}

          {/* Stones */}
          {stones.map(stone => {
            const isActive = stone.id === activeStoneRef.current;
            const angle = stone.spinAngle || 0;
            // Handle line endpoints: from center outward like a clock hand
            const handleLen = STONE_RADIUS - 2;
            const hx = Math.sin(angle) * handleLen;
            const hy = -Math.cos(angle) * handleLen;
            const handleColor = stone.color === 'red' ? '#7f1d1d' : '#713f12';
            return (
              <div key={stone.id} className="absolute" style={{ zIndex: 10 }}>
                {/* Shadow */}
                <div className="absolute rounded-full" style={{
                  width: STONE_RADIUS * 2 + 3, height: STONE_RADIUS * 2 + 3,
                  left: stone.x - STONE_RADIUS - 1 + 2, top: stone.y - STONE_RADIUS - 1 + 2,
                  backgroundColor: 'rgba(0,0,0,0.12)', filter: 'blur(2px)'
                }} />
                {/* Stone body */}
                <div className="absolute rounded-full" style={{
                  width: STONE_RADIUS * 2, height: STONE_RADIUS * 2,
                  left: stone.x - STONE_RADIUS, top: stone.y - STONE_RADIUS,
                  backgroundColor: stone.color === 'red' ? '#ef4444' : '#facc15',
                  borderWidth: 2, borderStyle: 'solid',
                  borderColor: stone.color === 'red' ? '#fca5a5' : '#fef08a',
                  boxShadow: isActive && sweepIntensity > 0.1
                    ? `0 0 ${sweepIntensity * 10}px rgba(255,200,50,0.5)` : 'inset 0 -2px 3px rgba(0,0,0,0.2)',
                }} />
                {/* Handle — line from center outward, rotates like an hour hand */}
                <svg className="absolute pointer-events-none" style={{
                  left: stone.x - STONE_RADIUS - 2, top: stone.y - STONE_RADIUS - 2,
                  width: STONE_RADIUS * 2 + 4, height: STONE_RADIUS * 2 + 4,
                  overflow: 'visible'
                }}>
                  <line
                    x1={STONE_RADIUS + 2} y1={STONE_RADIUS + 2}
                    x2={STONE_RADIUS + 2 + hx} y2={STONE_RADIUS + 2 + hy}
                    stroke={handleColor} strokeWidth="2.5" strokeLinecap="round" opacity="0.7"
                  />
                </svg>
              </div>
            );
          })}
        </div>

        {/* Sweep prompt overlay (viewport-space) */}
        {gamePhase === 'sliding' && (
          <div className="absolute pointer-events-none text-center"
            style={{ left: 0, right: 0, bottom: 24, opacity: sweepIntensity > 0.3 ? 0.25 : 0.6, transition: 'opacity 0.2s' }}>
            <div className="inline-block px-4 py-2 rounded-full text-white font-bold"
              style={{ fontSize: 15, background: 'rgba(0,0,0,0.35)', backdropFilter: 'blur(4px)', animation: sweepIntensity < 0.1 ? 'pulse 1s infinite' : 'none' }}>
              {sweepIntensity > 0.5 ? 'HURRY HARD! 🧹🧹' : sweepIntensity > 0.2 ? 'SWEEP! 🧹' : 'TAP TO SWEEP!'}
            </div>
          </div>
        )}

        {/* Aim indicator (viewport-space) */}
        {isAiming && aimStart && aimEnd && (
          <svg className="absolute top-0 left-0 pointer-events-none" width={VP_W} height={VP_H}>
            <line x1={aimStart.x} y1={aimStart.y} x2={aimEnd.x} y2={aimEnd.y}
              stroke={turn === 'red' ? '#ef4444' : '#facc15'} strokeWidth="3" strokeLinecap="round" opacity="0.7" />
            <circle cx={aimStart.x} cy={aimStart.y}
              r={Math.min(Math.hypot(aimStart.x - aimEnd.x, aimStart.y - aimEnd.y) / 2, 50)}
              fill="none" stroke={turn === 'red' ? '#ef4444' : '#facc15'} strokeWidth="2" opacity="0.4" />
            {(() => {
              const pw = Math.min(Math.hypot(aimStart.x - aimEnd.x, aimStart.y - aimEnd.y) / 8 / 25, 1);
              if (pw < 0.08) return null;
              return <text x={VP_W / 2} y={VP_H - 140} textAnchor="middle" fill="white" fontSize="12" opacity="0.55">
                Power: {Math.round(pw * 100)}% · {selectedTurn === 'inturn' ? 'In ↷' : '↶ Out'}
              </text>;
            })()}
          </svg>
        )}

        {/* Turn selection modal over the rock at hack */}
        {gamePhase === 'aim' && (() => {
          const screenY = VP_H / 2 + (NEAR_HACKS_Y - camY) * zoom;
          const screenX = VP_W / 2 + (CENTER_X - camX) * zoom;
          const r = STONE_RADIUS * zoom;
          const stoneColor = turn === 'red' ? '#ef4444' : '#facc15';
          const stoneBorder = turn === 'red' ? '#fca5a5' : '#fef08a';
          return (
            <>
              {/* Ghost stone */}
              <div className="absolute rounded-full opacity-50 pointer-events-none" style={{
                width: r * 2, height: r * 2,
                left: screenX - r, top: screenY - r,
                backgroundColor: stoneColor,
                borderWidth: 2, borderStyle: 'solid', borderColor: stoneBorder,
              }} />
              {/* Modal centered over the stone */}
              <div className="absolute flex flex-col items-center pointer-events-auto" style={{
                left: screenX - 90, top: screenY - 70, width: 180,
              }}>
                <div className="text-xs font-semibold mb-1.5 text-center" style={{
                  color: stoneColor, textShadow: '0 1px 3px rgba(0,0,0,0.8)',
                }}>
                  {turn.toUpperCase()}'s throw
                </div>
                <div className="flex gap-1 w-full">
                  <button onClick={() => setSelectedTurn('outturn')}
                    className="flex-1 py-1.5 rounded-l-lg font-semibold transition-all"
                    style={{
                      fontSize: 11,
                      background: selectedTurn === 'outturn' ? 'linear-gradient(135deg, #6366f1, #8b5cf6)' : 'rgba(55,65,81,0.9)',
                      color: selectedTurn === 'outturn' ? '#fff' : '#9ca3af',
                      border: selectedTurn === 'outturn' ? '2px solid #a78bfa' : '2px solid rgba(75,85,99,0.8)',
                      backdropFilter: 'blur(8px)',
                    }}>
                    <div className="flex items-center justify-center gap-1">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                        <path d="M4 12a8 8 0 0 1 14-5.3" /><polyline points="14 2 18 6.7 13 7.5" />
                      </svg>
                      <span>Out</span>
                    </div>
                  </button>
                  <button onClick={() => setSelectedTurn('inturn')}
                    className="flex-1 py-1.5 rounded-r-lg font-semibold transition-all"
                    style={{
                      fontSize: 11,
                      background: selectedTurn === 'inturn' ? 'linear-gradient(135deg, #6366f1, #8b5cf6)' : 'rgba(55,65,81,0.9)',
                      color: selectedTurn === 'inturn' ? '#fff' : '#9ca3af',
                      border: selectedTurn === 'inturn' ? '2px solid #a78bfa' : '2px solid rgba(75,85,99,0.8)',
                      backdropFilter: 'blur(8px)',
                    }}>
                    <div className="flex items-center justify-center gap-1">
                      <span>In</span>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                        <path d="M20 12a8 8 0 0 0-14-5.3" /><polyline points="10 2 6 6.7 11 7.5" />
                      </svg>
                    </div>
                  </button>
                </div>
                <div className="text-center mt-1" style={{ fontSize: 9, color: '#9ca3af', textShadow: '0 1px 2px rgba(0,0,0,0.6)' }}>
                  swipe up to throw
                </div>
              </div>
            </>
          );
        })()}

        {/* Zoom indicator */}
        {zoom > 1.05 && (
          <div className="absolute top-2 right-2 text-white text-xs px-2 py-1 rounded"
            style={{ background: 'rgba(0,0,0,0.3)', backdropFilter: 'blur(4px)' }}>
            {zoom.toFixed(1)}×
          </div>
        )}
      </div>

      {/* Score */}
      <div className="text-white mt-2 text-sm">
        This end:{' '}
        {currentScore.closest ? (
          <span className={currentScore.closest === 'red' ? 'text-red-400' : 'text-yellow-400'}>
            {currentScore.closest.toUpperCase()} scoring {currentScore.red || currentScore.yellow}
          </span>
        ) : 'No score yet'}
      </div>

      <button onClick={resetGame}
        className="mt-3 px-6 py-2 bg-blue-600 text-white rounded-lg font-semibold hover:bg-blue-700 active:bg-blue-800">
        New Game
      </button>

      <div className="text-gray-400 text-xs mt-3 text-center max-w-sm px-4">
        Swipe up from the hack. <strong className="text-gray-200">Tap to sweep</strong> as the stone slides.
        <br />Camera follows the stone and zooms in near the house.
      </div>

      <style>{`
        @keyframes pulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.05); } }
      `}</style>
    </div>
  );
};

export default CurlingGame;
