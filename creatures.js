// =====================================================================
//  CREATURES — Twinkle and the Gloomling (fur, eyes, feelings), plus the
//  small signs of life every character shares: heads that turn to look,
//  and picture bubbles that say what a friend is about without any words.
// =====================================================================
import * as THREE from './vendor/three.module.min.js';
import { mergeGeometries } from './vendor/BufferGeometryUtils.js';

const C = c => new THREE.Color(c), V3 = (x, y, z) => new THREE.Vector3(x, y, z);

export function createCreatures(cine) {
  const furs = [];
  // One rounded lump of a body: position, radii, top/bottom colour, fur length, optional tilt.
  function lump([x, y, z], [rx, ry, rz], top, bottom, len = 1, { rot = null, seg = 20, cone = false } = {}) {
    const g = cone ? new THREE.ConeGeometry(1, 2, seg, 5) : new THREE.SphereGeometry(1, seg, Math.round(seg * .7)); const p = g.attributes.position, n = p.count, col = new Float32Array(n * 3), fl = new Float32Array(n), a = C(top), b = C(bottom), k = new THREE.Color();
    for (let i = 0; i < n; i++) { k.lerpColors(b, a, THREE.MathUtils.smoothstep(p.getY(i), -.75, .55)); col.set([k.r, k.g, k.b], i * 3); fl[i] = len; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('furLen', new THREE.BufferAttribute(fl, 1)); g.scale(rx, ry, rz); if (rot) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...rot))); g.translate(x, y, z); return g;
  }
  // Shell fur: the same skin drawn a dozen times, each a little further out, keeping only the strands. One draw call.
  const SHELLS = 13;
  function fur(lumps, { len = .11, density = 34, glow = '#ffd9b0', amount = .9 } = {}) {
    const m = new THREE.MeshLambertMaterial({ vertexColors:true }), u = { uT:{ value:0 }, uN:{ value:SHELLS }, uPuff:{ value:1 }, uSway:{ value:V3(0, 0, 0) } }; const key = `fur${len}|${density}`;
    m.onBeforeCompile = () => {}; const im = new THREE.InstancedMesh(mergeGeometries(lumps), m, SHELLS), I = new THREE.Matrix4(); for (let i = 0; i < SHELLS; i++) im.setMatrixAt(i, I);
    cine.patch(m, key, sh => { Object.assign(sh.uniforms, u);
      sh.vertexShader = 'attribute float furLen; uniform float uT,uN,uPuff; uniform vec3 uSway; varying float vShell; varying vec3 vFur;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        vShell=float(gl_InstanceID)/(uN-1.); vFur=position; { float s=vShell*${len.toFixed(3)}*furLen*uPuff; transformed+=normal*s+(vec3(sin(uT*1.7+position.y*5.),0.,cos(uT*1.3+position.x*5.))*.16+uSway-vec3(0.,.42,0.))*s*vShell; }`);
      sh.fragmentShader = `varying float vShell; varying vec3 vFur; float fh(vec3 p){ p=fract(p*.3183+vec3(.11,.17,.13)); p*=17.; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }\n` + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        { vec3 q=vFur*${density.toFixed(1)}, c=floor(q); float r=fh(c), d=length(fract(q)-.5-.18*(vec3(fh(c+3.),fh(c+7.),fh(c+11.))-.5)); if(vShell>.01&&(r*.55+.5<vShell||d>.78*(1.-vShell*.72))) discard; diffuseColor.rgb*=mix(.50,1.12,vShell)*(.92+.16*r); }`); });
    cine.glowThrough(m, glow, amount, .3); im.frustumCulled = false; im.raycast = () => {}; furs.push({ im, u }); im.userData.fur = u; return im;
  }
  const shiny = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness:.12, envMapIntensity:1.4, ...o });
  const eyeTex = (inner, outer) => { const cv = document.createElement('canvas'); cv.width = cv.height = 128; const x = cv.getContext('2d'); let g = x.createRadialGradient(64, 78, 8, 64, 64, 62); g.addColorStop(0, inner); g.addColorStop(.62, outer); g.addColorStop(.80, '#1a1030'); g.addColorStop(1, '#1a1030'); x.fillStyle = g; x.fillRect(0, 0, 128, 128);
    x.fillStyle = '#120a22'; x.beginPath(); x.ellipse(64, 62, 25, 30, 0, 0, 7); x.fill(); x.fillStyle = '#fff'; x.beginPath(); x.ellipse(45, 40, 14, 17, -.4, 0, 7); x.fill(); x.globalAlpha = .85; x.beginPath(); x.arc(84, 86, 7, 0, 7); x.fill(); const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t; };
  // Big readable eyes: a dome with the iris painted on, always catching a highlight.
  function eye(x, y, z, r, tex, yaw) { const g = new THREE.Group(), d = new THREE.SphereGeometry(1, 24, 16), p = d.attributes.position, uv = d.attributes.uv; for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) * .5 + .5, p.getY(i) * .5 + .5);
    const m = new THREE.Mesh(d, new THREE.MeshStandardMaterial({ map:tex, emissive:'#ffffff', emissiveMap:tex, emissiveIntensity:.42, roughness:.08 })); m.scale.set(r * .92, r * 1.1, r * .5); g.add(m); g.position.set(x, y, z); g.rotation.y = yaw; return g; }
  const curve = (pts, r, mat) => new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(p => V3(...p))), 12, r, 6), mat);
  const core = (r, y, color) => { const m = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 10), new THREE.MeshLambertMaterial({ color })); m.position.y = y; m.castShadow = true; return m; };

  // ---------- Twinkle: a little star fox ----------
  function buildTwinkle() {
    const g = new THREE.Group(), O = '#ffb572', D = '#f2935a', W = '#fff3e2', L = '#b48cf2';
    const body = fur([ lump([0, .48, -.02], [.36, .40, .34], O, W), lump([0, .62, .20], [.26, .26, .20], W, W, 1.5), lump([-.17, .13, .20], [.12, .13, .16], D, '#7a4a5c', .5, { seg:12 }), lump([.17, .13, .20], [.12, .13, .16], D, '#7a4a5c', .5, { seg:12 }) ], { len:.10, density:42 });
    const head = new THREE.Group(); head.position.set(0, .82, .05);
    head.add(fur([ lump([0, .30, 0], [.42, .35, .36], O, O, .8, { seg:26 }), lump([-.25, .19, .10], [.21, .18, .21], W, W, 1.35), lump([.25, .19, .10], [.21, .18, .21], W, W, 1.35), lump([0, .17, .32], [.17, .12, .15], W, W, .25),
      lump([-.27, .70, -.02], [.17, .27, .09], L, O, .55, { rot:[0, 0, .26], cone:true, seg:12 }), lump([.27, .70, -.02], [.17, .27, .09], L, O, .55, { rot:[0, 0, -.26], cone:true, seg:12 }), lump([0, .63, .10], [.09, .10, .08], O, O, 1.9, { seg:10 }) ], { len:.075, density:48 }));
    const tex = eyeTex('#ffd36b', '#b0602a'), eyes = [eye(-.185, .32, .325, .105, tex, -.26), eye(.185, .32, .325, .105, tex, .26)]; head.add(...eyes);
    [-1, 1].forEach(s => { const e = new THREE.Mesh(new THREE.ConeGeometry(.10, .32, 10), new THREE.MeshLambertMaterial({ color:'#ffb7cf' })); e.scale.z = .35; e.position.set(s * .27, .67, .055); e.rotation.z = -s * .26; head.add(e); const b = new THREE.Mesh(new THREE.CircleGeometry(.055, 16), new THREE.MeshBasicMaterial({ color:'#ff8fa8', transparent:true, opacity:.55, depthWrite:false })); b.position.set(s * .31, .185, .385); b.rotation.y = s * .55; head.add(b); });
    const nose = new THREE.Mesh(new THREE.SphereGeometry(.052, 14, 10), shiny('#3a1f33')); nose.scale.set(1.25, .85, .8); nose.position.set(0, .225, .475); head.add(nose);
    const ink = new THREE.MeshBasicMaterial({ color:'#5a2c3c' }); head.add(curve([[-.075, .135, .455], [-.038, .108, .478], [0, .135, .485], [.038, .108, .478], [.075, .135, .455]], .010, ink));
    const tail = new THREE.Group(); tail.position.set(0, .34, -.30);
    tail.add(fur([ lump([0, .04, -.10], [.13, .13, .20], O, O, 1, { seg:14 }), lump([-.10, .20, -.30], [.20, .24, .22], O, D, 1.25), lump([-.17, .46, -.36], [.22, .26, .21], O, O, 1.35), lump([-.16, .72, -.28], [.14, .20, .14], W, W, 1.3, { seg:14 }) ], { len:.13, density:36 }));
    const star = new THREE.Mesh(starGeo(.17, .075, .07), new THREE.MeshStandardMaterial({ color:'#FFD24D', emissive:'#FFC83D', emissiveIntensity:.8, roughness:.3 })); star.position.set(-.13, 1.02, -.20); tail.add(star);
    const orbit = new THREE.Group(); orbit.visible = false; for (let i = 0; i < 3; i++) { const s = new THREE.Mesh(starGeo(.085, .038, .035), star.material); s.position.set(Math.cos(i * 2.094) * .78, .75 + i * .16, Math.sin(i * 2.094) * .78); orbit.add(s); }
    g.add(body, head, tail, core(.30, .45, O), orbit); g.userData = { head, tail, eyes, star, orbit, furs:[body, head.children[0], tail.children[0]] }; return g;
  }
  function starGeo(R, r, depth) { const s = new THREE.Shape(); for (let i = 0; i < 10; i++) { const a = Math.PI / 2 + i * Math.PI / 5, q = i % 2 ? r : R; s[i ? 'lineTo' : 'moveTo'](Math.cos(a) * q, Math.sin(a) * q); } s.closePath(); const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled:true, bevelSize:R * .12, bevelThickness:R * .14, bevelSegments:2 }); g.translate(0, 0, -depth / 2); return g; }

  // ---------- The Gloomling: a small sad storm cloud that lost its words ----------
  function buildGloomling() {
    const g = new THREE.Group(), T = '#a9a3dc', B = '#4d4685', bodyG = new THREE.Group();
    bodyG.add(fur([ lump([0, .70, 0], [.52, .48, .46], T, B, 1, { seg:28 }), lump([-.36, .60, 0], [.27, .27, .27], T, B, 1.1), lump([.36, .60, 0], [.27, .27, .27], T, B, 1.1), lump([-.20, 1.04, -.03], [.25, .23, .25], '#c3bdf0', T, 1.15), lump([.17, 1.12, -.03], [.29, .26, .27], '#c3bdf0', T, 1.15),
      lump([.07, 1.42, 0], [.07, .13, .07], '#d8d3ff', '#c3bdf0', 1.6, { seg:10, rot:[0, 0, -.4] }), lump([-.20, .16, .10], [.14, .11, .17], B, '#2f2a5c', .5, { seg:12 }), lump([.20, .16, .10], [.14, .11, .17], B, '#2f2a5c', .5, { seg:12 }) ], { len:.115, density:36, glow:'#b9c4ff', amount:1.1 }));
    const tex = eyeTex('#a8d4ff', '#5a62c8'), eyes = [eye(-.195, .80, .455, .150, tex, -.22), eye(.195, .80, .455, .150, tex, .22)], ink = new THREE.MeshBasicMaterial({ color:'#2b2450' });
    bodyG.add(...eyes, curve([[-.33, 1.005, .49], [-.21, 1.05, .52], [-.10, 1.10, .53]], .022, ink), curve([[.33, 1.005, .49], [.21, 1.05, .52], [.10, 1.10, .53]], .022, ink), curve([[-.085, .545, .60], [0, .59, .615], [.085, .545, .60]], .018, ink));
    [-1, 1].forEach(s => { const c = new THREE.Mesh(new THREE.CircleGeometry(.075, 16), new THREE.MeshBasicMaterial({ color:'#ff9fc4', transparent:true, opacity:.5, depthWrite:false })); c.position.set(s * .35, .635, .525); c.rotation.y = s * .5; bodyG.add(c); });
    g.add(bodyG, core(.44, .66, B)); g.userData = { body:bodyG, eyes, drip:0 }; return g;
  }

  // ---------- picture bubbles: what this friend is about, without a single word ----------
  function bubble(emoji) { const cv = document.createElement('canvas'); cv.width = cv.height = 160; const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.shadowColor = 'rgba(40,20,90,.35)'; x.shadowBlur = 10; x.shadowOffsetY = 4; x.beginPath(); x.roundRect(20, 12, 120, 108, 44); x.fill(); x.beginPath(); x.moveTo(66, 116); x.lineTo(80, 142); x.lineTo(96, 116); x.fill(); x.shadowColor = 'transparent'; x.font = '68px system-ui,sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(emoji, 80, 70);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; const s = new THREE.Sprite(new THREE.SpriteMaterial({ map:t, transparent:true, depthWrite:false, color:'#ffffff' })); s.position.y = 2.22; s.scale.setScalar(.001); s.renderOrder = 6; s.userData.k = 0; s.raycast = () => {}; return s; }
  function showBubble(s, on, dt, t) { const u = s.userData; u.k += ((on ? 1 : 0) - u.k) * Math.min(1, dt * 9); s.visible = u.k > .02; s.scale.setScalar(.84 * u.k * (1 + .04 * Math.sin(t * 3))); s.position.y = 2.22 + .04 * Math.sin(t * 2.1); }

  // ---------- heads that turn: call after the animation mixer, so it layers on top of any clip ----------
  const _p = V3(), _q = new THREE.Quaternion(), _qi = new THREE.Quaternion(), _r = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _w = V3();
  const headOf = root => { let h = null; root.traverse(o => { if (o.isBone && /head$/i.test(o.name)) h = o; }); return h; };
  function look(state, group, target, dt, strength = 1) { const h = state.head; if (!h) return; if (h.quaternion.equals(state.out)) h.quaternion.copy(state.base); else state.base.copy(h.quaternion);   // the mixer skips bones that hold still: never stack turns
    let yaw = 0, pitch = 0;
    if (target) { group.getWorldPosition(_p); _w.copy(target).sub(_p); yaw = Math.atan2(_w.x, _w.z) - group.rotation.y; yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw)); pitch = -Math.atan2(_w.y - 1.55, Math.hypot(_w.x, _w.z)); if (Math.abs(yaw) > 1.75) yaw = pitch = 0; }   // behind them: don't twist
    const k = Math.min(1, dt * 4.5); state.yaw += (THREE.MathUtils.clamp(yaw, -.95, .95) * strength - state.yaw) * k; state.pitch += (THREE.MathUtils.clamp(pitch, -.35, .4) * strength - state.pitch) * k; if (Math.abs(state.yaw) + Math.abs(state.pitch) < .004) return;
    h.parent.getWorldQuaternion(_q); _qi.copy(_q).invert(); const gy = group.rotation.y; _e.set(state.pitch, state.yaw, 0); _r.setFromEuler(_e); const G = new THREE.Quaternion().setFromAxisAngle(UP, gy); _r.premultiply(G).multiply(G.invert()); h.quaternion.premultiply(_qi.multiply(_r).multiply(_q)); state.out.copy(h.quaternion); }
  const UP = V3(0, 1, 0), lookState = root => ({ head:headOf(root), yaw:0, pitch:0, base:new THREE.Quaternion(), out:new THREE.Quaternion(9, 9, 9, 9) });

  let shown = SHELLS; function setShells(n) { if (n === shown) return; shown = n; furs.forEach(f => { f.im.count = n; f.u.uN.value = n; }); }
  function tick(t) { setShells({ high:12, mid:9, low:7, min:5 }[cine.tier] || 9); furs.forEach(f => { f.u.uT.value = t; }); }
  return { buildTwinkle, buildGloomling, bubble, showBubble, look, lookState, tick };
}
