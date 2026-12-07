export function startMenuKoi(layer, viewport, toggle, scrollContainer) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const tau = Math.PI * 2;
  const cycles = 40;
  const spriteWidth = 154;
  const spriteHeight = 70;
  let paused = false;
  let width = 0, height = 0, elapsed = 0, previous = 0, lastPaint = 0, frameId;
  let scrollingUntil = 0;

  // Each frame clips the same ASCII texture to its outline.
  const scales = document.createElement('canvas');
  scales.width = spriteWidth;
  scales.height = spriteHeight;
  const scalePen = scales.getContext('2d');
  if (!scalePen) return;
  scalePen.font = '8px Consolas, monospace';
  for (let index = 0; index < 107; index++) {
    const x = 21 + (index * 47 % 119);
    const y = 18 + (index * 29 % 34);
    scalePen.fillStyle = index % 4 ? '#fff6d9db' : '#682d2088';
    scalePen.fillText(index % 7 ? '.' : ':', x, y);
  }

  // Build reusable phases of two miniature koi. Only the position and heading change on screen.
  function sprite(phase, pale) {
    const layer = document.createElement('canvas');
    layer.width = spriteWidth;
    layer.height = spriteHeight;
    const pen = layer.getContext('2d');
    const tail = Math.sin(phase) * 12;
    const middle = Math.sin(phase + 1.22) * 6;
    const shoulder = Math.sin(phase + 2.27) * 2;
    const fin = Math.sin(phase + 1.7) * 4;
    pen.lineJoin = 'round';

    function shape(fill, draw) {
      pen.beginPath();
      draw();
      pen.closePath();
      pen.fillStyle = fill;
      pen.fill();
    }

    pen.shadowBlur = 7;
    pen.shadowColor = '#bd664d';
    shape(pale ? '#a09887' : '#827d79', () => {
      pen.moveTo(46, 35 + middle);
      pen.bezierCurveTo(34, 33 + middle, 27, 24 + tail, 9, 21 + tail);
      pen.bezierCurveTo(13, 27 + tail, 16, 32 + tail, 14, 35 + tail);
      pen.bezierCurveTo(15, 40 + tail, 12, 45 + tail, 8, 49 + tail);
      pen.bezierCurveTo(25, 49 + tail, 35, 40 + tail, 46, 40 + middle);
    });
    shape('#a09181', () => {
      pen.moveTo(101, 31);
      pen.quadraticCurveTo(76, 15, 68, 13 + middle + fin);
      pen.quadraticCurveTo(66, 24, 84, 33);
      pen.quadraticCurveTo(68, 41, 63, 53 + middle - fin);
      pen.quadraticCurveTo(83, 52, 101, 40);
    });
    const body = pen.createLinearGradient(0, 20, 0, 49);
    body.addColorStop(0, pale ? '#e5c7a3' : '#bb856e');
    body.addColorStop(.42, '#f2d7ac');
    body.addColorStop(1, '#a56d4a');
    function outline() {
      pen.moveTo(17, 36 + tail);
      pen.bezierCurveTo(43, 40 + middle, 60, 27 + middle, 83, 23 + shoulder);
      pen.bezierCurveTo(103, 17 + shoulder, 131, 17, 140, 29);
      pen.bezierCurveTo(151, 44, 121, 49, 99, 46 + shoulder);
      pen.bezierCurveTo(70, 43, 44, 43 + middle, 17, 38 + tail);
    }
    shape(body, outline);
    pen.shadowBlur = 0;
    pen.save();
    pen.clip();
    shape(pale ? '#ce4829' : '#dc5434', () => {
      pen.moveTo(44, 37 + middle);
      pen.bezierCurveTo(53, 30 + middle, 71, 28, 86, 23);
      pen.bezierCurveTo(112, 12, 129, 17, 136, 27);
      pen.bezierCurveTo(137, 38, 123, 36, 115, 43);
      pen.bezierCurveTo(102, 45, 100, 31, 86, 37);
      pen.bezierCurveTo(70, 43, 64, 35, 44, 40 + middle);
    });
    pen.drawImage(scales, 0, 0);
    pen.restore();
    pen.fillStyle = '#624939';
    pen.fillRect(134, 29, 2, 2);
    return layer;
  }

  const sprites = [false, true].map(pale => Array.from({length: cycles}, (_, i) => sprite(i / cycles * tau, pale)));


  const courses = [
    [[.06,.09],[.72,.02],[.94,.25],[.56,.49],[.14,.82],[.46,.98],[.92,.71],[.81,.34],[.24,.38]],
    [[.14,.57],[.02,.23],[.34,.04],[.82,.19],[.63,.43],[.36,.72],[.67,.97],[.94,.75],[.77,.52]],
    [[.07,.38],[.27,.06],[.87,.10],[.99,.38],[.57,.69],[.21,.91],[.79,.96],[.48,.48]],
    [[.07,.08],[.67,.06],[.94,.26],[.77,.52],[.90,.86],[.48,.96],[.15,.77],[.32,.44]],
  ];
  const swimmers = [
    {size:49, opacity:.36, kind:0, lane:0, start:.03, direction:1, pace:36, stroke:.93},
    {size:45, opacity:.31, kind:1, lane:1, start:.26, direction:-1, pace:39, stroke:1.03},
    {size:38, opacity:.25, kind:1, lane:2, start:.13, direction:1, pace:41, stroke:1.13},
    {size:84, opacity:.58, kind:0, lane:3, start:.29, direction:1, pace:34, stroke:.71},
    {size:76, opacity:.51, kind:1, lane:1, start:.66, direction:1, pace:38, stroke:.79},
    {size:76, opacity:.40, kind:1, lane:0, start:.84, direction:-1, pace:32, stroke:.76},
    {size:84, opacity:.44, kind:1, lane:2, start:.57, direction:-1, pace:36, stroke:.69},
    {size:76, opacity:.37, kind:1, lane:3, start:.48, direction:-1, pace:39, stroke:.84},
  ];
  // Keep sprite draws in small layers so they do not invalidate a full-screen canvas.
  const fish = swimmers.map(swimmer => {
    const canvas = document.createElement('canvas');
    const pen = canvas.getContext('2d');
    canvas.style.width = swimmer.size + 'px';
    canvas.style.height = (swimmer.size * .46) + 'px';
    canvas.style.opacity = swimmer.opacity;
    return { ...swimmer, canvas, pen, stride: -1 };
  });
  if (fish.some(({pen}) => !pen)) return;
  layer.append(...fish.map(({canvas}) => canvas));

  function curve(p0, p1, p2, p3, t) {
    return p1 + .5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 +
      t * (3 * p1 - 3 * p2 + p3 - p0)));
  }

  // Sample by distance so the fish glide at similar speeds through straight stretches and bends.
  function buildCourse(waypoints, size) {
    const rim = size * .59;
    const rangeX = Math.max(0, width - 2 * rim);
    const rangeY = Math.max(0, height - 2 * rim);
    const at = index => waypoints[(index + waypoints.length) % waypoints.length];
    const samples = [];
    let length = 0;
    for (let index = 0; index < waypoints.length; index++) {
      const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = [at(index - 1), at(index), at(index + 1), at(index + 2)];
      for (let step = 0; step < 20; step++) {
        const t = step / 20;
        const x = rim + rangeX * curve(x0, x1, x2, x3, t);
        const y = rim + rangeY * curve(y0, y1, y2, y3, t);
        const previous = samples.at(-1);
        if (previous) length += Math.hypot(x - previous.x, y - previous.y);
        samples.push({x, y, distance: length});
      }
    }
    length += Math.hypot(samples[0].x - samples.at(-1).x, samples[0].y - samples.at(-1).y);
    samples.push({...samples[0], distance: length});
    return {samples, length};
  }

  function positionAt(course, distance) {
    const along = ((distance % course.length) + course.length) % course.length;
    const index = course.samples.findIndex(point => point.distance > along);
    const a = course.samples[index - 1], b = course.samples[index];
    const t = (along - a.distance) / (b.distance - a.distance);
    return [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t];
  }

  function swim(seconds) {
    if (!width || !height) return;
    fish.forEach((koi, index) => {
      const {course, size, start, direction, pace, stroke, kind, canvas, pen} = koi;
      const pulse = .44 * seconds + index * 1.81;
      const distance = course.length * start + direction * (seconds * pace + 12 * Math.sin(pulse));
      const [x, y] = positionAt(course, distance);
      const [behindX, behindY] = positionAt(course, distance - direction * 9);
      const [aheadX, aheadY] = positionAt(course, distance + direction * 9);
      const beat = seconds * stroke + index * .21 + .10 * Math.sin(pulse);
      const sway = .036 * Math.sin(beat * tau + .8);
      const stride = Math.floor(beat * cycles) % cycles;
      const angle = Math.atan2(aheadY - behindY, aheadX - behindX) + sway;
      canvas.style.transform = 'translate3d(' + (x - size / 2) + 'px,' + (y - size * .23) + 'px,0) rotate(' + angle + 'rad)';
      if (stride === koi.stride) return;
      koi.stride = stride;
      pen.clearRect(0, 0, canvas.width, canvas.height);
      pen.drawImage(sprites[kind][stride], 0, 0, canvas.width, canvas.height);
    });
  }

  function resize() {
    width = viewport.clientWidth;
    height = viewport.clientHeight;
    // These small, soft-edged sprites do not need a full-density phone canvas.
    if (width === 0 || height === 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    for (const koi of fish) {
      koi.course = buildCourse(courses[koi.lane], koi.size);
      const renderWidth = Math.round(koi.size * dpr);
      const renderHeight = Math.round(koi.size * .46 * dpr);
      if (koi.canvas.width !== renderWidth || koi.canvas.height !== renderHeight) {
        koi.canvas.width = renderWidth;
        koi.canvas.height = renderHeight;
        koi.stride = -1;
      }
    }
    swim(elapsed);
  }

  function frame(now) {
    if (previous) elapsed += Math.min(now - previous, 65) / 1000;
    previous = now;
    // Give scrolling more time to paint without changing the koi's speed.
    const paintInterval = now < scrollingUntil ? 80 : 32;
    if (now - lastPaint >= paintInterval) {
      swim(elapsed);
      lastPaint = now;
    }
    frameId = requestAnimationFrame(frame);
  }

  function syncPlayback() {
    const playing = !paused && !reduced.matches;
    toggle.hidden = reduced.matches;
    toggle.setAttribute('aria-pressed', String(playing));
    toggle.title = playing ? 'Pause koi animation' : 'Play koi animation';
    cancelAnimationFrame(frameId);
    previous = 0;
    lastPaint = 0;
    if (playing && !document.hidden) frameId = requestAnimationFrame(frame);
  }

  function togglePlayback() {
    paused = !paused;
    syncPlayback();
  }

  function markScrolling() {
    scrollingUntil = performance.now() + 140;
  }

  toggle.addEventListener('click', togglePlayback);
  scrollContainer.addEventListener('scroll', markScrolling, { passive: true });
  document.addEventListener('visibilitychange', syncPlayback);
  reduced.addEventListener('change', syncPlayback);
  const observer = new ResizeObserver(resize);
  observer.observe(viewport);
  resize();
  syncPlayback();

  return () => {
    cancelAnimationFrame(frameId);
    observer.disconnect();
    toggle.removeEventListener('click', togglePlayback);
    scrollContainer.removeEventListener('scroll', markScrolling);
    document.removeEventListener('visibilitychange', syncPlayback);
    reduced.removeEventListener('change', syncPlayback);
    fish.forEach(({canvas}) => canvas.remove());
  };
}

const menu = document.getElementById('bistro-menu');
const layer = document.getElementById('menu-koi');
const toggle = document.getElementById('menu-koi-toggle');
const scrollContainer = document.getElementById('menu-scroll-container');
if (layer && menu && toggle && scrollContainer) startMenuKoi(layer, menu, toggle, scrollContainer);
