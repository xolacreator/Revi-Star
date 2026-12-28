// =====================================================================
//  CINEMA — the harbor's look. Twelve rendering techniques, one module:
//   1 procedural noise     synthesised on the GPU at load (nothing to download)
//   2 normal maps          derived from the same height fields
//   3 roughness maps       wet stone shines, dry stone doesn't
//   4 ambient occlusion    baked in the paving seams + contact shade under everything
//   5 HDR sky              one shader paints the sky AND lights the scene (PMREM)
//   6 soft shadows         a tight, filtered shadow map
//   7 planar reflection    the sea and the puddles mirror the town
//   8 subsurface scatter   light glows through leaves, petals and creatures
//   9 particles            one pooled draw call for dust, petals, sparkles, splashes
//  10 volumetric light     lighthouse beam, lamp cones, city searchlights
//  11 motion blur          edge-only, and off for prefers-reduced-motion
//  12 colour grade         soft highlight roll-off, split toning, vignette, dither
//  a1.js owns the game; this file owns the pixels. ?q=high|mid|low|min pins the quality.
// =====================================================================
import * as THREE from './vendor/three.module.min.js';
import { mergeGeometries } from './vendor/BufferGeometryUtils.js';

export const PLAZA_R = 9;
const REFLECT_LAYER = 2;                  // only what is worth mirroring gets drawn twice
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const lin = c => new THREE.Color(c);      // hex → linear working colour

const NOISE = /* glsl */`
float h11(float p){ p=fract(p*.1031); p*=p+33.33; p*=p+p; return fract(p); }
float h21(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
vec2  h22(vec2 p){ vec3 q=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973)); q+=dot(q,q.yzx+33.33); return fract((q.xx+q.yz)*q.zy); }
float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y); }
float fbm(vec2 p){ float a=.5,s=0.; for(int i=0;i<5;i++){ s+=a*vn(p); p=mat2(1.6,1.2,-1.2,1.6)*p; a*=.5; } return s; }
// tileable version: the lattice wraps every "per" cells
float vnT(vec2 p,float per){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); vec2 a=mod(i,per),b=mod(i+1.,per); return mix(mix(h21(a),h21(vec2(b.x,a.y)),f.x),mix(h21(vec2(a.x,b.y)),h21(b),f.x),f.y); }
float fbmT(vec2 uv,float per){ float a=.5,s=0.; for(int i=0;i<5;i++){ s+=a*vnT(uv*per+float(i)*7.,per); per*=2.; a*=.5; } return s; }
`;
const QUAD_VS = `varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }`;

// Sky palettes. "gloom" is the moonlit harbor before today's reading; the rest are the hours after it.
const PALETTES = {
  gloom:   { top:'#070b26', mid:'#1b2560', low:'#45509a', hor:'#8f8fce', sun:'#cfe0ff', sunI:5,  key:'#b8c6ff', keyI:1.05, hemi:.62, rim:'#7f8dff', rimI:.95, fog:'#4b5494', stars:1.0, aurora:.55, cloud:'#5a66ad' },
  morning: { top:'#2f6fc4', mid:'#64a8ea', low:'#f3bfae', hor:'#ffe3b4', sun:'#fff0d0', sunI:5, key:'#ffe6c4', keyI:1.45, hemi:.85, rim:'#9fc4ff', rimI:.7,  fog:'#e6d6d2', stars:.0,  aurora:.0,  cloud:'#fff4ea' },
  day:     { top:'#1f4fae', mid:'#5b7fe0', low:'#d79be0', hor:'#ffd2a8', sun:'#ffe2b0', sunI:5.5, key:'#ffe2bd', keyI:1.4,  hemi:.8,  rim:'#c48dff', rimI:.85, fog:'#d9a4bb', stars:.25, aurora:.15, cloud:'#ffc9d6' },
  evening: { top:'#0e0b36', mid:'#3f2486', low:'#c8437f', hor:'#ff9a5c', sun:'#ffc890', sunI:5, key:'#ffc592', keyI:1.25, hemi:.7,  rim:'#c77dff', rimI:1.0, fog:'#a5649a', stars:.7,  aurora:.6,  cloud:'#d878a8' },
};
const hourPalette = h => (h >= 5 && h < 11) ? 'morning' : (h >= 17 || h < 5) ? 'evening' : 'day';

export function createCinema({ renderer, scene, camera, qs, lights }) {
  const { hemi, sun, fill, rim } = lights;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canHDR = !!(renderer.extensions.get('EXT_color_buffer_float') || renderer.extensions.get('EXT_color_buffer_half_float'));
  const HDR = canHDR ? THREE.HalfFloatType : THREE.UnsignedByteType;
  // Every tier keeps the whole look; what changes is resolution and how often mirrors and shadows refresh. Only "min" drops effects.
  const TIERS = {
    high: { dpr:1.75, samples:4, refl:512, every:2, shadow:2048, shadowEvery:2, bloom:1, blur:1 },
    mid:  { dpr:1.4,  samples:4, refl:384, every:2, shadow:1024, shadowEvery:2, bloom:1, blur:1 },
    low:  { dpr:1.1,  samples:2, refl:256, every:3, shadow:1024, shadowEvery:3, bloom:1, blur:0 },
    min:  { dpr:.9,   samples:0, refl:0,   every:0, shadow:512,  shadowEvery:4, bloom:0, blur:0 },
  };
  const pinned = qs.get('q');
  let saved = null; try { saved = JSON.parse(localStorage.getItem('ll_quality2')); } catch (e) {}
  let tier = TIERS[pinned] ? pinned : !canHDR ? 'min' : (saved && TIERS[saved.t] && Date.now() - saved.at < 3 * 864e5) ? saved.t : 'mid';
  const ORDER = ['high', 'mid', 'low', 'min'];

  renderer.shadowMap.type = THREE.PCFShadowMap;          // filtered (soft) in this three.js release
  renderer.shadowMap.autoUpdate = false;                 // render() decides how often shadows redraw
  renderer.info.autoReset = false;                       // several passes per frame: count them all
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); quad.frustumCulled = false;
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  function pass(mat, target) { quad.material = mat; renderer.setRenderTarget(target); renderer.render(quad, quadCam); }

  // ---------- 1-4. GPU texture synthesis: height field → colour, normal, AO/roughness ----------
  function rt(size, type, { srgb = false, mips = true, wrap = false } = {}) {
    const t = new THREE.WebGLRenderTarget(size, size, { type, depthBuffer:false, generateMipmaps:mips,
      minFilter: mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter, magFilter: THREE.LinearFilter,
      colorSpace: srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace, anisotropy: mips ? Math.min(4, renderer.capabilities.getMaxAnisotropy()) : 1 });
    if (wrap) t.texture.wrapS = t.texture.wrapT = THREE.RepeatWrapping;
    return t;
  }
  const baked = [];
  function bake(target, frag, uniforms = {}) {
    const m = new THREE.ShaderMaterial({ vertexShader:QUAD_VS, fragmentShader:`precision highp float; varying vec2 vUv;\n${NOISE}\n${frag}`, uniforms, depthTest:false, depthWrite:false });
    baked.push([m, target]); return target;
  }
  // One surface = a height function (world units in .r, spare masks in .gba) + a colour function.
  function surface(size, extent, { height, colour, bump = 1, wrap = true }) {
    const H = bake(rt(size, HDR, { mips:false, wrap }), `${height}\nvoid main(){ gl_FragColor=surf(vUv); }`);
    const u = () => ({ tH:{ value:H.texture }, px:{ value:1 / size }, scale:{ value:bump * size / extent } });
    const N = bake(rt(size, THREE.UnsignedByteType, { wrap }), `uniform sampler2D tH; uniform float px,scale;
      void main(){ float l=texture2D(tH,vUv-vec2(px,0)).r,r=texture2D(tH,vUv+vec2(px,0)).r,d=texture2D(tH,vUv-vec2(0,px)).r,u=texture2D(tH,vUv+vec2(0,px)).r;
        gl_FragColor=vec4(normalize(vec3((l-r)*.5*scale,(d-u)*.5*scale,1.))*.5+.5,1.); }`, u());
    const C = bake(rt(size, THREE.UnsignedByteType, { srgb:true, wrap }), `uniform sampler2D tH; uniform float px,scale;\n${colour}\nvoid main(){ gl_FragColor=vec4(col(vUv,texture2D(tH,vUv)),1.); }`, u());
    const O = bake(rt(size, THREE.UnsignedByteType, { wrap }), `uniform sampler2D tH; uniform float px,scale;\n${colour}\nvoid main(){ vec4 h=texture2D(tH,vUv); float a=0.; // cavity AO: how far below the neighbourhood is this texel?
        for(int i=0;i<12;i++){ float an=float(i)*2.4,rr=(2.+float(i)*1.4)*px; a+=max(0.,texture2D(tH,vUv+vec2(cos(an),sin(an))*rr).r-h.r); }
        gl_FragColor=vec4(clamp(1.-a/12.*AO_K,0.,1.),rough(vUv,h),0.,1.); }`, u());
    return { map:C.texture, normalMap:N.texture, orm:O.texture, height:H.texture };
  }
  // Puddles keep the plaza lively: a mask shared by height (flat), roughness (glossy) and the mirror.
  const PUDDLE = `float puddle(vec2 p){ float n=fbm(p*.42+3.7); return smoothstep(.545,.60,n)*(1.-smoothstep(8.0,8.5,length(p))); }`;
  const plaza = surface(1024, PLAZA_R * 2, { wrap:false, bump:.95, height:`${PUDDLE}
    vec4 surf(vec2 uv){ vec2 p=(uv-.5)*18.; float r=length(p),a=atan(p.y,p.x)/6.28318+.5;
      float rim=step(8.12,r), w=mix(.60,.88,rim), rr=rim>0.?r-8.12:r, ri=floor(rr/w)+rim*40.;
      float mid=rim>0.?8.56:(ri+.5)*w, n=max(6.,floor(6.28318*mid/mix(.92,1.35,rim)));
      float au=a*n+h11(ri*3.1+.7)*.9, id=mod(floor(au),n); vec2 key=vec2(id,ri);
      vec2 cell=vec2((fract(au)-.5)*6.28318*mid/n,(fract(rr/w)-.5)*w), hs=vec2(3.14159*mid/n,w*.5);
      vec2 q=abs(cell)-hs+.075; float d=length(max(q,0.))+min(max(q.x,q.y),0.)-.045;      // rounded paver
      float stone=smoothstep(.012,-.05,d), rnd=h21(key+.5);
      float h=stone*(.055+rnd*.018)+(dot(cell,h22(key)-.5)*.03)*stone;
      h+=(fbm(p*3.)-.5)*.022+(vn(p*26.)-.5)*.007*stone;
      // star inlay (brass) at the heart of the plaza
      float st=abs(fract(a*5.-.25)-.5)*2.; float star=smoothstep(.03,-.03,r-mix(.62,1.98,pow(st,2.2))); float ring=smoothstep(.05,.02,abs(r-2.25))+smoothstep(.045,.015,abs(r-8.10));
      h=mix(h,.075,clamp(star+ring,0.,1.));
      float wet=puddle(p)*(1.-clamp(star+ring,0.,1.)); h=mix(h,.052,wet*.92);
      return vec4(h,rnd+step(.5,rim)*2.,stone,clamp(star+ring,0.,1.)); }`,
    colour:`#define AO_K 26.\n${PUDDLE}
    vec3 col(vec2 uv,vec4 h){ vec2 p=(uv-.5)*18.; bool rim=h.g>1.5; float rnd=fract(h.g);
      vec3 a=vec3(.60,.42,.33),b=vec3(.76,.60,.47),c=vec3(.52,.36,.42); vec3 s=rnd<.5?mix(a,b,rnd*2.):mix(b,c,rnd*2.-1.);
      if(rim) s=mix(vec3(.20,.17,.36),vec3(.30,.25,.50),rnd);
      s*=.80+.42*fbm(p*2.2+rnd*9.); s=mix(vec3(.17,.12,.14),s,smoothstep(.1,.9,h.b));
      s=mix(s,vec3(.95,.64,.22)*(.85+.3*fbm(p*7.)),h.a);
      s=mix(s,s*vec3(1.05,.95,.98),fbm(p*.6)); return mix(s,s*.45,puddle(p)*(1.-h.a)); }
    float rough(vec2 uv,vec4 h){ vec2 p=(uv-.5)*18.; float r=mix(.95,.66+.2*fbm(p*4.),h.b); r=mix(r,.26,h.a); return mix(r,.035,puddle(p)*(1.-h.a)); }` });
  const plaster = surface(512, 2, { bump:.55, height:`vec4 surf(vec2 uv){ // painted brick, softly weathered
      vec2 g=uv*vec2(5.,10.); float row=floor(g.y); g.x+=mod(row,2.)*.5; vec2 id=vec2(mod(floor(g.x),5.),row),c=fract(g)-.5; vec2 q=abs(c*vec2(.4,.2))-vec2(.2,.1)+.026; float d=length(max(q,0.))+min(max(q.x,q.y),0.)-.012;
      float s=smoothstep(.006,-.016,d); return vec4(s*(.028+.012*h21(id))+(fbmT(uv,8.)-.5)*.03,h21(id),s,0.); }`,
    colour:`#define AO_K 30.\nvec3 col(vec2 uv,vec4 h){ return mix(vec3(.55),vec3(.86+.16*h.g),h.b)*(.84+.28*fbmT(uv,6.)); }
    float rough(vec2 uv,vec4 h){ return mix(.95,.72+.16*fbmT(uv,12.),h.b); }` });
  const shingle = surface(512, 2, { bump:.8, height:`vec4 surf(vec2 uv){ vec2 g=uv*vec2(8.,7.); float row=floor(g.y); g.x+=mod(row,2.)*.5; vec2 id=vec2(mod(floor(g.x),8.),row),c=fract(g);
      float edge=.14+.16*pow(abs(c.x-.5)*2.,2.2); float s=smoothstep(edge-.05,edge+.05,c.y)*smoothstep(.5,.455,abs(c.x-.5));
      return vec4(s*(.075-.055*c.y+.012*h21(id))+(fbmT(uv,16.)-.5)*.012,h21(id),s,0.); }`,
    colour:`#define AO_K 22.\nvec3 col(vec2 uv,vec4 h){ return mix(vec3(.35),vec3(.72+.42*h.g),h.b)*(.86+.24*fbmT(uv,10.)); }
    float rough(vec2 uv,vec4 h){ return mix(.9,.42+.22*h.g,h.b); }` });
  const wood = surface(512, 1.5, { bump:.5, height:`vec4 surf(vec2 uv){ float b=uv.y*4.,id=floor(b),f=fract(b); float s=smoothstep(.5,.45,abs(f-.5));
      float g=vnT(vec2(uv.x*3.+h11(id)*3.,uv.y*64.),64.)*.6+vnT(vec2(uv.x*6.,uv.y*128.),128.)*.4; return vec4(s*.035+g*.014*s,h11(id+.3),s,g); }`,
    colour:`#define AO_K 26.\nvec3 col(vec2 uv,vec4 h){ return mix(vec3(.3),mix(vec3(.72),vec3(1.12),h.a)*(.82+.3*h.g),h.b); }
    float rough(vec2 uv,vec4 h){ return mix(.95,.55+.25*h.a,h.b); }` });
  const waves = bake(rt(256, THREE.UnsignedByteType, { wrap:true }), `float H(vec2 u){ return fbmT(u,6.)+.5*abs(fbmT(u+.37,10.)-.5); }
    void main(){ float e=1./256.; gl_FragColor=vec4(normalize(vec3((H(vUv-vec2(e,0))-H(vUv+vec2(e,0)))*7.,(H(vUv-vec2(0,e))-H(vUv+vec2(0,e)))*7.,1.))*.5+.5,H(vUv)); }`).texture;
  function bakeAll() { const old = renderer.getRenderTarget(); for (const [m, t] of baked) pass(m, t); renderer.setRenderTarget(old); }
  bakeAll();

  // Repeat is done in the shader so every building can share the same three textures.
  function pbr(set, { color = '#fff', rx = 1, ry = 1, normal = 1, metal = 0, env = 1, ...rest } = {}) {
    const m = new THREE.MeshStandardMaterial({ color, map:set.map, normalMap:set.normalMap, aoMap:set.orm, roughnessMap:set.orm, roughness:1, metalness:metal, envMapIntensity:env, normalScale:new THREE.Vector2(normal, normal), ...rest });
    if (rx !== 1 || ry !== 1) patch(m, `rep${rx}x${ry}`, sh => { sh.vertexShader = sh.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>
      vMapUv*=vec2(${rx.toFixed(2)},${ry.toFixed(2)}); vNormalMapUv=vMapUv; vAoMapUv=vMapUv; vRoughnessMapUv=vMapUv;`); });
    return m;
  }
  function patch(m, key, fn) { // stackable onBeforeCompile
    const prev = m.userData.patches || (m.userData.patches = []); prev.push([key, fn]);
    m.onBeforeCompile = sh => prev.forEach(p => p[1](sh)); m.customProgramCacheKey = () => prev.map(p => p[0]).join('|'); m.needsUpdate = true; return m;
  }
  const WORLDPOS = sh => { if (sh.vertexShader.includes('vCinePos')) return;
    sh.vertexShader = 'varying vec3 vCinePos;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      { vec4 cp=vec4(transformed,1.);
      #ifdef USE_INSTANCING
        cp=instanceMatrix*cp;
      #endif
      vCinePos=(modelMatrix*cp).xyz; }`);
    sh.fragmentShader = 'varying vec3 vCinePos;\n' + sh.fragmentShader; };

  // Fold a prop's many little static meshes into one per material: same picture, a fraction of the draw calls.
  function batch(group) {
    const by = new Map(); group.updateMatrixWorld(true); const inv = group.matrixWorld.clone().invert();
    group.traverse(o => { if (o.isMesh && !o.isInstancedMesh && !o.isSkinnedMesh && !o.children.length && !Array.isArray(o.material) && !o.material.transparent && !o.userData.live) { const k = o.material.uuid + (o.castShadow ? 1 : 0) + (o.receiveShadow ? 1 : 0); (by.get(k) || by.set(k, []).get(k)).push(o); } });
    for (const list of by.values()) { if (list.length < 2) continue;
      const m = new THREE.Mesh(mergeGeometries(list.map(o => { const g = (o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone()).applyMatrix4(inv.clone().multiply(o.matrixWorld)); for (const a in g.attributes) if (!['position', 'normal', 'uv'].includes(a)) g.deleteAttribute(a); return g; })), list[0].material);
      m.castShadow = list[0].castShadow; m.receiveShadow = list[0].receiveShadow; m.layers.mask = list[0].layers.mask; list.forEach(o => o.removeFromParent()); group.add(m); }
    return group;
  }

  // ---------- shared, animated uniforms ----------
  const U = { uTime:{ value:0 }, uBloom:{ value:0 }, uRefl:{ value:null }, uReflOn:{ value:0 }, uReflM:{ value:new THREE.Matrix4() }, uWaves:{ value:waves },
    uTop:{ value:lin('#000') }, uMid:{ value:lin('#000') }, uLow:{ value:lin('#000') }, uHor:{ value:lin('#000') }, uCloud:{ value:lin('#000') },
    uSunCol:{ value:lin('#fff') }, uSunDir:{ value:V3(-.135, .088, -.98).normalize() }, uStars:{ value:1 }, uAurora:{ value:.5 }, uFog:{ value:lin('#000') },
    uBack:{ value:V3(0, 0, 0) }, uBackCol:{ value:lin('#fff') } };

  // ---------- 5. HDR sky: resolution-independent, and the scene's light source ----------
  const SKY = /* glsl */`uniform vec3 uTop,uMid,uLow,uHor,uCloud,uSunCol,uSunDir; uniform float uTime,uStars,uAurora;
    vec3 skyColor(vec3 d,float detail){ float y=max(d.y,0.); vec3 c=mix(uHor,uLow,smoothstep(.01,.085,y)); c=mix(c,uMid,smoothstep(.07,.24,y)); c=mix(c,uTop,smoothstep(.2,.7,y));
      float s=max(dot(d,uSunDir),0.); c+=uSunCol*(smoothstep(.99955,.99972,s)*.55+pow(s,900.)*.12+pow(s,60.)*.035+pow(s,7.)*.016);   // disc + halo: far brighter than 1.0
      if(detail>.5){ vec2 q=d.xz/(y+.16);
        vec2 g=vec2(atan(d.x,-d.z)*70.,d.y*80.); vec2 id=floor(g); vec2 o=h22(id)*.7+.15; float tw=.6+.4*sin(uTime*2.+h21(id)*40.);
        c+=vec3(.9,.95,1.2)*smoothstep(.11,.0,length(fract(g)-o))*step(.86,h21(id+3.))*tw*uStars*smoothstep(.04,.16,y)*1.7;
        if(uAurora>.02&&y>.02&&y<.6){ float w=fbm(vec2(q.x*.7+uTime*.012,q.y*.35)); float band=exp(-pow((d.y-.20-.12*(w-.5)*2.)*9.,2.));
        c+=mix(vec3(.16,.9,.75),vec3(.85,.30,.95),smoothstep(.3,.7,w))*band*(.35+.65*vn(vec2(q.x*7.+uTime*.05,1.)))*uAurora*.42; }
        if(y>.02&&y<.7){ float cl=fbm(q*vec2(.55,1.1)+vec2(uTime*.010,0.)); cl=smoothstep(.50,.78,cl)*smoothstep(.02,.14,y)*(1.-smoothstep(.42,.7,y));
        c=mix(c,uCloud*(.55+.6*pow(s,3.))+uSunCol*.012*pow(s,10.),cl*.72); } }
      return d.y<0.?mix(uHor,uFog_,smoothstep(0.,-.12,d.y)):c; }`.replace('uFog_', 'uLow*.35');
  const skyU = { uBg:{ value:null }, uHasBg:{ value:0 }, uDetail:{ value:1 } }; for (const k of ['uTop','uMid','uLow','uHor','uCloud','uSunCol','uSunDir','uTime','uStars','uAurora','uBloom']) skyU[k] = U[k];
  const skyMat = new THREE.ShaderMaterial({ side:THREE.BackSide, depthWrite:false, fog:false, uniforms:skyU,
    vertexShader:`varying vec3 vD; varying vec2 vUv; void main(){ vUv=uv; vD=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader:`precision highp float; varying vec3 vD; varying vec2 vUv; uniform sampler2D uBg; uniform float uHasBg,uDetail,uBloom;\n${NOISE}\n${SKY}
      void main(){ vec3 c=skyColor(normalize(vD),uDetail); if(uHasBg>.5) c=texture2D(uBg,vUv).rgb*mix(.55,1.,uBloom); gl_FragColor=vec4(c,1.); }` });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(150, 48, 32), skyMat); sky.renderOrder = 3;   /* last of the solid things: only the visible sky is shaded */ sky.frustumCulled = false; sky.layers.enable(REFLECT_LAYER);
  scene.add(sky); scene.background = null;
  const pmrem = new THREE.PMREMGenerator(renderer), envScene = new THREE.Scene(); let envRT = null;
  { const m = skyMat.clone(); m.uniforms = { ...skyU, uDetail:{ value:0 } }; envScene.add(new THREE.Mesh(new THREE.SphereGeometry(20, 32, 16), m)); }
  function relight() { const old = envRT; envRT = pmrem.fromScene(envScene, 0, .1, 50); scene.environment = envRT.texture; if (old) old.dispose(); }

  // ---------- the neon city: one instanced draw call, windows computed per pixel (always crisp) ----------
  {
    const N = 84, g = new THREE.BoxGeometry(1, 1, 1); g.translate(0, .5, 0); const seeds = new Float32Array(N), dim = new Float32Array(N * 3);
    const city = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({ uniforms:{ uTime:U.uTime, uBloom:U.uBloom, uHor:U.uHor, uLow:U.uLow, uMid:U.uMid }, vertexShader:`attribute float seed; attribute vec3 dim; varying float vS,vZ; varying vec3 vP,vN,vDim;
      void main(){ vS=seed; vDim=dim; vP=position*dim; vN=normal; vec4 w=modelMatrix*instanceMatrix*vec4(position,1.); vZ=length(w.xz); gl_Position=projectionMatrix*viewMatrix*w; }`,
      fragmentShader:`precision highp float; varying float vS,vZ; varying vec3 vP,vN,vDim; uniform float uTime,uBloom; uniform vec3 uHor,uLow,uMid;\n${NOISE}
      vec3 neon(float h){ return h<.3?vec3(.2,.75,1.):h<.58?vec3(1.,.22,.62):h<.82?vec3(1.,.72,.25):vec3(.4,1.,.72); }
      void main(){ vec3 body=mix(vec3(.030,.026,.085),uLow*.10+uMid*.06,.6); vec3 c=body;
        if(vN.y<.5){ vec2 u=abs(vN.x)>.5?vec2(vP.z,vP.y):vec2(vP.x,vP.y); vec2 cs=vec2(.50+.2*h11(vS*7.),.58), g=u/cs, id=floor(g)+vS*113., f=fract(g);
          vec2 aa=fwidth(g)*.7; vec2 e=smoothstep(vec2(.18)-aa,vec2(.18)+aa,f)*(1.-smoothstep(vec2(.80)-aa,vec2(.80)+aa,f)); float win=mix(e.x*e.y,.38,clamp(max(aa.x,aa.y)*1.3-.35,0.,1.));
          float on=step(1.-mix(.16,.52,uBloom),h21(id)); float fl=.75+.25*sin(uTime*(.3+h21(id+9.))+h21(id)*30.);
          c+=mix(vec3(1.,.72,.42),neon(h21(id+5.)),step(.45,h21(id+2.)))*win*on*fl*mix(.75,1.5,uBloom);
          float top=smoothstep(vDim.y-.42,vDim.y-.30,vP.y)*step(.45,h11(vS*3.)); c+=neon(h11(vS*5.))*top*mix(.35,2.4,uBloom)*(.8+.2*sin(uTime*1.3+vS*20.)); }
        float haze=clamp((vZ-40.)/62.,0.,1.)*.62+.50*exp(-vP.y*.55); gl_FragColor=vec4(mix(c,mix(uHor,uLow,.45)*.62,clamp(haze,0.,.9)),1.); }` }), N);
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(); let s = 7; const R = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < N; i++) { const back = i % 2, a = -Math.PI / 2 + ((i + .5) / N - .5) * Math.PI * 1.25 + (R() - .5) * .05, r = back ? 86 + R() * 14 : 64 + R() * 12;
      const w = 3 + R() * 3.4, h = (back ? 5 : 2.2) + Math.pow(R(), 1.8) * (back ? 11 : 5.5); dim.set([w, h, w], i * 3); seeds[i] = R();
      M.compose(V3(Math.cos(a) * r, -.4, Math.sin(a) * r), Q.setFromEuler(E.set(0, -a + Math.PI / 2 + (R() - .5) * .5, 0)), V3(w, h, w)); city.setMatrixAt(i, M); }
    g.setAttribute('seed', new THREE.InstancedBufferAttribute(seeds, 1)); g.setAttribute('dim', new THREE.InstancedBufferAttribute(dim, 3)); city.frustumCulled = false; city.layers.enable(REFLECT_LAYER); scene.add(city);
  }

  // ---------- 7. planar reflection: a second camera under the sea ----------
  const mirrorCam = new THREE.PerspectiveCamera(); mirrorCam.layers.set(REFLECT_LAYER); let mirrorRT = null;
  Object.values(lights).forEach(l => l.layers.enable(REFLECT_LAYER));
  const mirrored = o => { o.traverse(c => { if (!c.isSprite && !c.userData.fur) c.layers.enable(REFLECT_LAYER); }); return o; };
  function renderMirror() {
    const p = camera.position, d = camera.getWorldDirection(V3()); mirrorCam.position.set(p.x, -p.y, p.z); mirrorCam.up.set(0, -1, 0);
    mirrorCam.lookAt(p.x + d.x, -p.y - d.y, p.z + d.z); mirrorCam.projectionMatrix.copy(camera.projectionMatrix); mirrorCam.projectionMatrixInverse.copy(camera.projectionMatrixInverse); mirrorCam.updateMatrixWorld();
    U.uReflM.value.set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1).multiply(mirrorCam.projectionMatrix).multiply(mirrorCam.matrixWorldInverse);
    const on = U.uReflOn.value; U.uReflOn.value = 0;
    renderer.setRenderTarget(mirrorRT); renderer.clear(); renderer.render(scene, mirrorCam); U.uReflOn.value = on;
  }

  // ---------- the sea ----------
  const waterU = { uShallow:{ value:lin('#5fd6d2') }, uDeep:{ value:lin('#0d3a66') }, uHero:{ value:V3(0, 0, 0) } }; for (const k of ['uTime','uBloom','uRefl','uReflOn','uReflM','uWaves','uTop','uMid','uLow','uHor','uCloud','uSunCol','uSunDir','uStars','uAurora']) waterU[k] = U[k];
  const water = new THREE.Mesh(new THREE.RingGeometry(PLAZA_R - .1, 100, 96, 1), new THREE.ShaderMaterial({ uniforms:waterU, vertexShader:`varying vec3 vW; void main(){ vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader:`precision highp float; varying vec3 vW; uniform sampler2D uRefl,uWaves; uniform float uReflOn,uBloom; uniform mat4 uReflM; uniform vec3 uShallow,uDeep,uHero;\n${NOISE}\n${SKY}
      void main(){ vec3 V=cameraPosition-vW; float dist=length(V); V/=dist; vec2 p=vW.xz; float r=length(p);
        vec3 n1=texture2D(uWaves,p*.055+vec2(uTime*.010,uTime*.006)).xyz*2.-1., n2=texture2D(uWaves,p*.021-vec2(uTime*.004,uTime*.007)).xyz*2.-1., n3=texture2D(uWaves,p*.16+vec2(-uTime*.021,uTime*.013)).xyz*2.-1.;
        vec2 nx=n1.xy*.55+n2.xy*.75+n3.xy*.35; float calm=1./(1.+dist*.022); vec3 N=normalize(vec3(nx.x*.20*calm,1.,nx.y*.20*calm));
        float F=.03+.97*pow(1.-max(dot(N,V),0.),4.2); vec3 R=reflect(-V,N); R.y=abs(R.y); vec3 rc;
        if(uReflOn>.5){ vec4 q=uReflM*vec4(vW,1.); vec2 uv=q.xy/q.w+nx*vec2(.030,.055)*calm; rc=min(texture2D(uRefl,clamp(uv,.002,.998)).rgb,vec3(3.)); } else rc=min(skyColor(R,0.),vec3(3.));
        float shore=exp(-max(r-9.,0.)*.42), swell=.5+.5*n2.x; vec3 body=mix(uDeep,uShallow,shore*.75+.10*swell); body*=mix(.34,1.,uBloom);
        if(dist<30.){ float ca=1.-abs(texture2D(uWaves,p*.13+nx*.16+uTime*.008).a-.55)*4.; body+=uShallow*smoothstep(0.,1.,ca)*(.05+.16*shore)*mix(.35,1.,uBloom)*smoothstep(30.,22.,dist); }   // light dancing through the shallows
        vec3 c=mix(body,rc,clamp(F*1.25+.16,0.,.96));
        vec3 Hh=normalize(V+uSunDir); vec3 Ng=normalize(vec3(nx.x*.5,1.,nx.y*.5)); if(dist>12.){ float sp2=texture2D(uWaves,p*.45+vec2(uTime*.03,-uTime*.02)).a; c+=min(uSunCol,vec3(12.))*pow(max(dot(Ng,Hh),0.),420.)*smoothstep(.50,.66,sp2)*smoothstep(12.,26.,dist)*.5; }   // glitter path
        if(r<11.5){ float lap=r-9.03-.10*sin(uTime*.9+atan(p.y,p.x)*3.)-.35*(texture2D(uWaves,p*.11+uTime*.012).a-.55);                              // foam laps the stone
        float fo=smoothstep(.26,.0,lap)+.45*smoothstep(.10,.0,abs(lap-.55-.2*sin(uTime*.6)))*smoothstep(.35,.62,texture2D(uWaves,p*.30).a); c=mix(c,mix(uLow,vec3(1.),.62)*mix(.6,1.05,uBloom),clamp(fo,0.,1.)*.75*smoothstep(11.5,10.6,r)); }
        float fog=smoothstep(34.,96.,dist); c=mix(c,mix(uHor,uLow,.45)*.62,fog*.85); gl_FragColor=vec4(c,1.); }` }));
  water.rotation.x = -Math.PI / 2; water.renderOrder = 2; scene.add(water);

  // ---------- the plaza ----------
  const dockMat = pbr(plaza, { color:'#fff', normal:1.0, env:.55 });
  patch(dockMat, 'plaza', sh => { WORLDPOS(sh); Object.assign(sh.uniforms, { uRefl:U.uRefl, uReflOn:U.uReflOn, uReflM:U.uReflM, uTime:U.uTime, uWaves:U.uWaves });
    sh.fragmentShader = 'uniform sampler2D uRefl,uWaves; uniform float uReflOn,uTime; uniform mat4 uReflM;\n' + sh.fragmentShader.replace('#include <opaque_fragment>', `{ // puddles + a faint sheen on the damp stone mirror the town
        float wet=1.-smoothstep(.05,.30,roughnessFactor); if(uReflOn>.5){ vec4 q=uReflM*vec4(vCinePos.x,0.,vCinePos.z,1.); vec2 rip=(texture2D(uWaves,vCinePos.xz*.35+uTime*.012).xy-.5)*.010+(normal.xy-normalize(vNormal).xy)*.05*(1.-wet);
          vec3 rc=min(texture2D(uRefl,q.xy/q.w+rip).rgb,vec3(3.)); float f=.10+.90*pow(1.-max(dot(normalize(vViewPosition),normalize(vNormal)),0.),3.); outgoingLight=mix(outgoingLight,rc,wet*clamp(.30+f,0.,.88)+(1.-wet)*f*.10); } }
      #include <opaque_fragment>`); });
  const dock = new THREE.Mesh(new THREE.CircleGeometry(PLAZA_R, 96), dockMat); dock.rotation.x = -Math.PI / 2; dock.renderOrder = 1; dock.position.y = .02; dock.receiveShadow = true; scene.add(dock);
  { const m = pbr(plaster, { color:'#7a6f9c', rx:28, ry:.5, normal:.8 }); const wall = new THREE.Mesh(new THREE.CylinderGeometry(PLAZA_R, PLAZA_R + .06, .5, 96, 1, true), m); wall.position.y = -.23; scene.add(wall); }

  // ---------- 4. contact shade: the soft dark under anything that touches the ground ----------
  const blobTex = (() => { const cv = document.createElement('canvas'); cv.width = cv.height = 128; const x = cv.getContext('2d'), g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    [[0, .95], [.35, .72], [.62, .33], [.85, .07], [1, 0]].forEach(([o, a]) => g.addColorStop(o, `rgba(255,255,255,${a})`)); x.fillStyle = g; x.fillRect(0, 0, 128, 128); return new THREE.CanvasTexture(cv); })();
  const flat = new THREE.PlaneGeometry(1, 1); flat.rotateX(-Math.PI / 2);
  const shade = new THREE.InstancedMesh(flat, new THREE.MeshBasicMaterial({ map:blobTex, color:'#0b0620', transparent:true, opacity:.62, depthWrite:false, polygonOffset:true, polygonOffsetFactor:-1 }), 64);
  shade.count = 0; shade.renderOrder = 1; shade.frustumCulled = false; scene.add(shade); const movers = []; const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _up = V3(0, 1, 0);
  function contact(x, z, sx, sz = sx, rot = 0) { const i = shade.count++; _m.compose(V3(x, .032, z), _q.setFromAxisAngle(_up, rot), V3(sx, 1, sz)); shade.setMatrixAt(i, _m); shade.instanceMatrix.needsUpdate = true; return i; }
  function contactFor(obj, size) { movers.push({ obj, size, i:contact(0, 0, .001) }); }
  // Walls darken toward the ground, where light can't reach.
  const grounded = (m, h = .8) => patch(m, 'ground' + h, sh => { WORLDPOS(sh); sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>', `outgoingLight*=mix(vec3(.42,.36,.50),vec3(1.),smoothstep(-.05,${h.toFixed(2)},vCinePos.y));\n#include <opaque_fragment>`); });

  // ---------- 8. subsurface scattering: light arriving from behind bleeds through ----------
  function glowThrough(m, tint = '#ffd0a0', amount = 1, wrap = .5) {
    const T = lin(tint); return patch(m, `sss${tint}${amount}${wrap}`, sh => { sh.uniforms.uSssT = { value:T }; sh.uniforms.uBack = U.uBack; sh.uniforms.uBackCol = U.uBackCol;
      sh.fragmentShader = 'uniform vec3 uSssT,uBack,uBackCol;\n' + sh.fragmentShader.replace('#include <opaque_fragment>', `{ vec3 sN=normalize(normal),sV=normalize(vViewPosition),sL=normalize(uBack+sN*${wrap.toFixed(2)});
        float through=pow(clamp(dot(sV,-sL),0.,1.),2.5), edge=pow(1.-clamp(dot(sN,sV),0.,1.),2.2); outgoingLight+=diffuseColor.rgb*uSssT*uBackCol*(through*.9+edge*.55)*${amount.toFixed(2)}; }\n#include <opaque_fragment>`); });
  }

  // Leafy crowns: soft leaf cards share one bent normal field, so the crown shades like a cloud of leaves.
  const leafTex = (() => { const cv = document.createElement('canvas'); cv.width = cv.height = 128; const x = cv.getContext('2d'); let s = 11; const R = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 26; i++) { const a = R() * 6.28, r = Math.sqrt(R()) * 40, v = 175 + R() * 80 | 0; x.save(); x.translate(64 + Math.cos(a) * r, 64 + Math.sin(a) * r); x.rotate(R() * 6.28); x.fillStyle = `rgb(${v},${v},${v})`; x.beginPath(); x.moveTo(-15, 0); x.quadraticCurveTo(0, -11, 16, 0); x.quadraticCurveTo(0, 11, -15, 0); x.fill(); x.restore(); }
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; })();
  function crown(blobs, color, count = 150, card = .62) {
    const g = new THREE.PlaneGeometry(card, card), im = new THREE.InstancedMesh(g, null, count), nrm = new Float32Array(count * 3), M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), C = new THREE.Color(), base = lin(color); let k = Math.round(blobs[0][1] * 977 + color.charCodeAt(2) * 31); const R = () => (k = (k * 16807 + 11) % 2147483647) / 2147483647;
    for (let i = 0; i < count; i++) { const b = blobs[i % 3 === 2 ? blobs.length - 1 : 0], u = R() * 2 - 1, a = R() * 6.283, s = Math.sqrt(1 - u * u), n = V3(s * Math.cos(a), u, s * Math.sin(a)), r = b[3] * (.80 + R() * .24);
      M.compose(V3(b[0] + n.x * r, b[1] + n.y * r * .88, b[2] + n.z * r), Q.setFromEuler(E.set(R() * 6.28, R() * 6.28, R() * 6.28)), V3(1, 1, 1).multiplyScalar(.75 + R() * .55)); im.setMatrixAt(i, M); nrm.set([n.x, n.y + .25, n.z], i * 3);
      C.copy(base).multiplyScalar(.68 + R() * .55 + n.y * .16); im.setColorAt(i, C); }
    g.setAttribute('crownN', new THREE.InstancedBufferAttribute(nrm, 3));
    const m = new THREE.MeshStandardMaterial({ map:leafTex, alphaTest:.5, side:THREE.DoubleSide, roughness:.85, envMapIntensity:.6 });
    patch(m, 'leaf', sh => { sh.uniforms.uTime = U.uTime; sh.vertexShader = 'attribute vec3 crownN; uniform float uTime;\n' + sh.vertexShader.replace('#include <defaultnormal_vertex>', 'vec3 transformedNormal=normalize(normalMatrix*crownN);')
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n transformed.xy+=vec2(sin(uTime*1.7+crownN.x*9.),cos(uTime*1.3+crownN.z*8.))*.035;`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', 'vec3 normal=normalize(vNormal); vec3 nonPerturbedNormal=normal;'); });
    glowThrough(m, '#e8ff9a', 1.5, .35); im.material = m; im.raycast = () => {}; return mirrored(im);
  }

  // A real five-petal blossom (petals take the material colour, the heart stays golden), one mesh each.
  const blossom = (() => { const list = [], paint = (g, r, gr, b) => { const n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) a.set([r, gr, b], i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); list.push(g); };
    for (let i = 0; i < 5; i++) { const p = new THREE.SphereGeometry(1, 10, 8); p.scale(.62, .16, .42); p.rotateZ(.38); p.translate(.68, .20, 0); p.rotateY(i * Math.PI * .4); paint(p, 1, 1, 1); }
    const h = new THREE.SphereGeometry(.34, 10, 8); h.scale(1, .7, 1); h.translate(0, .16, 0); paint(h, 1.6, 1.1, .25); const g = mergeGeometries(list); g.rotateX(.5); return g; })();
  function flower(color, r) { const m = new THREE.Mesh(blossom, glowThrough(new THREE.MeshStandardMaterial({ color, vertexColors:true, roughness:.55 }), '#ffd8e6', 1.1)); const h = new THREE.Group(); m.scale.setScalar(r); m.castShadow = true; h.add(m); return h; }

  // ---------- 9. particles: every spark, petal and puff in one draw call ----------
  const PN = 520, P = { pos:new Float32Array(PN * 3), col:new Float32Array(PN * 4), size:new Float32Array(PN) }, parts = Array.from({ length:PN }, () => ({ life:0 })); let pNext = 0;
  const pGeo = new THREE.BufferGeometry(); pGeo.setAttribute('position', new THREE.BufferAttribute(P.pos, 3).setUsage(THREE.DynamicDrawUsage)); pGeo.setAttribute('pc', new THREE.BufferAttribute(P.col, 4).setUsage(THREE.DynamicDrawUsage)); pGeo.setAttribute('ps', new THREE.BufferAttribute(P.size, 1).setUsage(THREE.DynamicDrawUsage));
  const pU = { uScale:{ value:600 } }; const points = new THREE.Points(pGeo, new THREE.ShaderMaterial({ transparent:true, depthWrite:false, blending:THREE.CustomBlending, blendSrc:THREE.OneFactor, blendDst:THREE.OneMinusSrcAlphaFactor, uniforms:pU,
    vertexShader:`attribute vec4 pc; attribute float ps; uniform float uScale; varying vec4 vC; void main(){ vC=pc; vec4 v=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*v; gl_PointSize=ps*uScale/max(.1,-v.z); }`,
    fragmentShader:`varying vec4 vC; void main(){ float d=length(gl_PointCoord-.5)*2.; float a=smoothstep(1.,.15,d); a=a*a; gl_FragColor=vec4(vC.rgb*a,abs(vC.a)*a*step(0.,vC.a)); }` })); points.frustumCulled = false; points.renderOrder = 5; scene.add(points);
  // glow: >0 additive HDR light · 0 soft matter (dust, petals)
  function emit(o) { const p = parts[pNext]; pNext = (pNext + 1) % PN; Object.assign(p, { g:0, drag:0, sway:0, size:.1, glow:0, floor:-9 }, o); p.max = p.life; p.c = lin(o.color); p.ph = Math.random() * 6; }
  const rnd = (a, b) => a + Math.random() * (b - a);
  function burst(pos, color = '#FFE9A8', n = 24) { for (let i = 0; i < n; i++) { const a = Math.random() * 6.283, e = rnd(.1, 1.2), s = rnd(2.4, 5.4); emit({ x:pos.x, y:pos.y + 1, z:pos.z, vx:Math.cos(a) * Math.cos(e) * s, vy:Math.sin(e) * s, vz:Math.sin(a) * Math.cos(e) * s, g:5, drag:.8, life:rnd(.55, 1.05), size:rnd(.12, .26), color, glow:1.6 }); } }
  function dust(x, z) { for (let i = 0; i < 3; i++) emit({ x:x + rnd(-.15, .15), y:.06, z:z + rnd(-.15, .15), vx:rnd(-.5, .5), vy:rnd(.35, .9), vz:rnd(-.3, .6), drag:2.4, life:rnd(.5, .9), size:rnd(.16, .34), color:'#e9d2bd', glow:0 }); }
  function splash(x, z) { for (let i = 0; i < 6; i++) { const a = Math.random() * 6.283; emit({ x, y:.05, z, vx:Math.cos(a) * rnd(.5, 1.3), vy:rnd(1.2, 2.5), vz:Math.sin(a) * rnd(.5, 1.3), g:7, life:rnd(.35, .6), size:rnd(.05, .11), color:'#d9f6ff', glow:.5 }); } }
  const petalTrees = []; let petalT = 0;
  function petals(x, y, z, color) { petalTrees.push({ x, y, z, color }); }
  function stepParticles(dt, t) {
    petalT -= dt; if (petalT <= 0 && petalTrees.length) { petalT = .22; const b = petalTrees[Math.random() * petalTrees.length | 0]; emit({ x:b.x + rnd(-1, 1), y:b.y + rnd(-.3, .8), z:b.z + rnd(-1, 1), vx:rnd(.1, .7), vy:-.42, vz:rnd(-.2, .3), sway:1, life:6, size:rnd(.10, .17), color:b.color, floor:.05 }); }
    for (let i = 0; i < PN; i++) { const p = parts[i], j = i * 3, k = i * 4; if (p.life <= 0) { P.size[i] = 0; P.pos[j + 1] = -50; continue; }
      p.life -= dt; p.vy -= p.g * dt; const f = Math.exp(-p.drag * dt); p.vx *= f; p.vz *= f; if (p.drag > 1) p.vy *= f; if (p.y > p.floor) { p.x += (p.vx + p.sway * Math.sin(t * 1.6 + p.ph) * .5) * dt; p.y += p.vy * dt; p.z += p.vz * dt; }
      const q = Math.max(0, p.life / p.max), a = Math.min(1, q * 2.5) * Math.min(1, (1 - q) * 12 + .2), L = p.glow > 0 ? p.glow : .85; P.pos[j] = p.x; P.pos[j + 1] = p.y; P.pos[j + 2] = p.z; P.size[i] = p.size * (p.glow > 0 ? .45 + .55 * q : p.sway ? 1 : 1.6 - .6 * q);
      const v = a * L * (p.glow > 0 || p.sway ? 1 : .34); P.col[k] = p.c.r * v; P.col[k + 1] = p.c.g * v; P.col[k + 2] = p.c.b * v; P.col[k + 3] = p.glow > 0 ? 0 : a * (p.sway ? .95 : .34); }
    pGeo.attributes.position.needsUpdate = pGeo.attributes.pc.needsUpdate = pGeo.attributes.ps.needsUpdate = true;
  }

  // ---------- 10. volumetric light ----------
  function beam(len, r0, r1, color, strength, { seg = 20, up = false } = {}) { const g = new THREE.CylinderGeometry(r0, r1, len, seg, 1, true); g.translate(0, -len / 2, 0); if (up) g.rotateZ(Math.PI);
    const u = { uC:{ value:lin(color) }, uK:{ value:strength }, uLen:{ value:len }, uTime:U.uTime }; const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent:true, depthWrite:false, side:THREE.DoubleSide, blending:THREE.AdditiveBlending, uniforms:u,
      vertexShader:`varying vec3 vN,vV,vW; varying float vL; uniform float uLen; void main(){ vL=abs(position.y)/uLen; vec4 v=modelViewMatrix*vec4(position,1.); vV=-v.xyz; vN=normalMatrix*normal; vW=(modelMatrix*vec4(position,1.)).xyz; gl_Position=projectionMatrix*v; }`,
      fragmentShader:`precision highp float; varying vec3 vN,vV,vW; varying float vL; uniform vec3 uC; uniform float uK,uTime;\n${NOISE}\nvoid main(){ float e=abs(dot(normalize(vN),normalize(vV))); float a=pow(e,2.2)*pow(1.-vL,1.6)*smoothstep(0.,.04,vL); a*=.65+.7*vn(vW.xy*.8+vec2(uTime*.18,vW.z*.6)); gl_FragColor=vec4(uC*a*uK,1.); }` })); m.renderOrder = 4; m.raycast = () => {}; m.userData.k = u.uK; m.userData.base = strength; return m; }
  const beams = new THREE.Group(); let beamOrigin = null, beamLit = 0;
  function lighthouseBeam(x, y, z) { beamOrigin = V3(x, y, z); [0, Math.PI].forEach(o => { const b = beam(24, .28, 2.6, '#ffe2a0', .42, { seg:28 }), h = new THREE.Group(); b.rotation.z = Math.PI / 2 - .05; h.add(b); h.rotation.y = o; h.userData.b = b; beams.add(h); }); beams.position.copy(beamOrigin); scene.add(beams); }
  const pools = []; function lampLight(x, y, z, color = '#ffc878') { const b = beam(y - .1, .10, 1.45, color, .34); b.position.set(x, y - .05, z); scene.add(b);
    const p = new THREE.Mesh(flat, new THREE.MeshBasicMaterial({ map:blobTex, color, transparent:true, opacity:.34, depthWrite:false, blending:THREE.AdditiveBlending })); p.scale.set(5.2, 1, 5.2); p.position.set(x, .036, z); p.renderOrder = 2; p.raycast = () => {}; scene.add(p); pools.push({ b, p }); }
  const city = []; [['#ff5fb4', -30], ['#5fd0ff', -11], ['#b884ff', 12], ['#ffcf6b', 31]].forEach(([c, x], i) => { const b = beam(46, .4, 7, c, .10, { up:true }); b.position.set(x, 3, -66); b.layers.enable(REFLECT_LAYER); scene.add(b); city.push({ b, i }); });

  // ---------- 11 + 12. the lens: bloom, motion blur, colour grade ----------
  let main = null, b1 = null, b2 = null, b3 = null, b4 = null;
  const post = (frag, u) => new THREE.ShaderMaterial({ vertexShader:QUAD_VS, fragmentShader:`precision highp float; varying vec2 vUv;\n${frag}`, uniforms:u, depthTest:false, depthWrite:false });
  const bright = post(`uniform sampler2D t; uniform vec2 px; void main(){ vec3 c=vec3(0.); for(int x=0;x<2;x++)for(int y=0;y<2;y++){ vec3 s=min(texture2D(t,vUv+(vec2(x,y)-.5)*px*2.).rgb,vec3(6.)); float l=max(s.r,max(s.g,s.b)); c+=s*smoothstep(1.02,2.2,l); } gl_FragColor=vec4(c*.25,1.); }`, { t:{ value:null }, px:{ value:new THREE.Vector2() } });
  const blur = post(`uniform sampler2D t; uniform vec2 d; void main(){ vec3 c=texture2D(t,vUv).rgb*.227; vec2 a=d*1.385,b=d*3.231; c+=(texture2D(t,vUv+a).rgb+texture2D(t,vUv-a).rgb)*.316; c+=(texture2D(t,vUv+b).rgb+texture2D(t,vUv-b).rgb)*.0703; gl_FragColor=vec4(c,1.); }`, { t:{ value:null }, d:{ value:new THREE.Vector2() } });
  const grade = post(`uniform sampler2D t,b1,b2; uniform float uGlow,uBloom,uAspect,uSeed; uniform vec2 uVel;
    vec3 shoulder(vec3 c){ vec3 k=vec3(.62); return mix(c,k+(1.-k)*(1.-exp(-(c-k)/(1.-k))),step(k,c)); }
    void main(){ vec2 q=(vUv-vec2(.5,.47))*vec2(uAspect,1.); vec3 c;
      float sp=dot(uVel,uVel); if(sp>1e-7){ vec2 v=uVel*smoothstep(.14,.52,length(q)); c=vec3(0.); for(int i=0;i<7;i++) c+=texture2D(t,vUv+v*(float(i)/6.-.5)).rgb; c/=7.; } else c=texture2D(t,vUv).rgb;   // the hero stays sharp, the edges streak
      c+=(texture2D(b1,vUv).rgb*.55+texture2D(b2,vUv).rgb*.75)*uGlow;
      c=shoulder(c); float l=dot(c,vec3(.2126,.7152,.0722));
      c=mix(vec3(l),c,mix(1.06,1.13,uBloom)); vec3 sh=mix(vec3(.88,.94,1.20),vec3(.95,.92,1.12),uBloom), hi=mix(vec3(1.00,1.01,1.05),vec3(1.07,1.01,.93),uBloom); c*=mix(sh,hi,smoothstep(.02,.62,l));   // cool shadows, warm light
      c*=1.-.34*smoothstep(.32,.98,length(q*vec2(.92,.80)));
      vec3 s=mix(c*12.92,1.055*pow(max(c,vec3(.0031308)),vec3(1./2.4))-.055,step(.0031308,c)); s=mix(s,s*s*(3.-2.*s),.20);
      s+=(fract(sin(dot(gl_FragCoord.xy+uSeed,vec2(12.9898,78.233)))*43758.5453)-.5)/255.; gl_FragColor=vec4(s,1.); }`, { t:{ value:null }, b1:{ value:null }, b2:{ value:null }, uGlow:{ value:1 }, uBloom:U.uBloom, uAspect:{ value:1 }, uSeed:{ value:0 }, uVel:{ value:new THREE.Vector2() } });
  grade.toneMapped = false;

  function applyTier() { const q = TIERS[tier], w = innerWidth, h = innerHeight, d = Math.min(devicePixelRatio || 1, q.dpr), W = Math.round(w * d), H = Math.round(h * d);
    renderer.setPixelRatio(d); renderer.setSize(w, h); [main, b1, b2, b3, b4, mirrorRT].forEach(t => t && t.dispose());
    main = new THREE.WebGLRenderTarget(W, H, { type:HDR, samples:q.samples }); const mk = s => new THREE.WebGLRenderTarget(Math.max(2, W >> s), Math.max(2, H >> s), { type:HDR, depthBuffer:false });
    b1 = mk(2); b2 = mk(2); b3 = mk(4); b4 = mk(4); mirrorRT = q.refl ? new THREE.WebGLRenderTarget(Math.round(q.refl * Math.min(1, w / h)), Math.round(q.refl * Math.min(1, h / w)) || q.refl, { type:HDR }) : null;
    U.uRefl.value = mirrorRT && mirrorRT.texture; U.uReflOn.value = 0; pU.uScale.value = H * .95; grade.uniforms.uAspect.value = w / h;
    if (sun.shadow.mapSize.x !== q.shadow) { sun.shadow.mapSize.set(q.shadow, q.shadow); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; } renderer.shadowMap.needsUpdate = true; } }

  // ---------- 6. soft shadows ----------
  sun.castShadow = true; sun.shadow.radius = 4.5; sun.shadow.bias = -.0006; sun.shadow.normalBias = .035; Object.assign(sun.shadow.camera, { left:-13, right:13, top:13, bottom:-13, near:1, far:44 }); sun.shadow.camera.updateProjectionMatrix();
  scene.add(sun.target);

  // ---------- mood: gloom (moonlit) → bloom (today's hour) ----------
  const A = PALETTES.gloom, B = PALETTES[hourPalette(qs.get('hour') !== null ? +qs.get('hour') : new Date().getHours())], cA = {}, cB = {};
  for (const k of ['top','mid','low','hor','sun','key','rim','fog','cloud']) { cA[k] = lin(A[k]); cB[k] = lin(B[k]); }
  let mood = -1, envMood = -1, dim = 1; const mix = (a, b, k) => a + (b - a) * k;
  function setMood(k) { if (Math.abs(k - mood) < 1e-4) return; mood = k; U.uBloom.value = k;
    [['uTop','top'],['uMid','mid'],['uLow','low'],['uHor','hor'],['uCloud','cloud']].forEach(([u, c]) => U[u].value.lerpColors(cA[c], cB[c], k)); U.uSunCol.value.lerpColors(cA.sun, cB.sun, k).multiplyScalar(mix(A.sunI, B.sunI, k));
    U.uStars.value = mix(A.stars, B.stars, k); U.uAurora.value = mix(A.aurora, B.aurora, k);
    sun.color.lerpColors(cA.key, cB.key, k); sun.intensity = mix(A.keyI, B.keyI, k); rim.color.lerpColors(cA.rim, cB.rim, k); rim.intensity = mix(A.rimI, B.rimI, k); hemi.intensity = mix(A.hemi, B.hemi, k) * dim;
    U.uBackCol.value.copy(rim.color).lerp(U.uSunCol.value.clone().multiplyScalar(1 / Math.max(1, mix(A.sunI, B.sunI, k))), .6).multiplyScalar(mix(.75, 1.15, k)); scene.fog.color.lerpColors(cA.fog, cB.fog, k); scene.environmentIntensity = mix(.62, .72, k);
    if (envMood < 0 || Math.abs(k - envMood) > .49 || (k >= 1 && envMood < 1)) { envMood = k; relight(); } }
  function setDim(k) { dim = k; const m = mood; mood = -1; setMood(m); }   // the hush before a transformation
  scene.fog.near = 26; scene.fog.far = 95;

  // ---------- frame ----------
  const prevVP = new THREE.Matrix4(), curVP = new THREE.Matrix4(), _a = V3(), _b = V3(); let frame = 0, seen = 0, sum = 0, first = true;
  // Governor: start in the middle, react within about a second, try "high" once if there is room to spare.
  let last = 0, warm = 0, good = 0, bad = 0, triedUp = tier === 'high', locked = !!pinned, before = null;
  function setTier(t) { tier = t; seen = sum = good = bad = 0; warm = -.6; applyTier(); try { localStorage.setItem('ll_quality2', JSON.stringify({ t:tier, at:Date.now() })); } catch (e) {} console.info('[cinema] quality →', tier); }
  function watch() { const n = performance.now(), d = (n - last) / 1000; last = n; if (locked || d > 1) return;   // d > 1: the tab was hidden
    if ((warm += d) < 1.2) return; seen++; sum += d; if (sum < .8 || seen < 4) return; const avg = sum / seen, i = ORDER.indexOf(tier); seen = sum = 0;
    const capped = avg > .0320 && avg < .0347;                                    // iPhone Low Power Mode holds every page at 30 fps
    if (before && capped && before.capped) { const t = before.t; locked = true; setTier(t); return; }   // so going lower cannot help: put the quality back
    before = null;
    if (avg > .0195) { good = 0; if ((++bad >= 2 || avg > .028) && i < ORDER.length - 1) { before = { t:tier, capped }; triedUp = true; setTier(ORDER[i + 1]); } }
    else { bad = 0; if (avg < .0175 && !triedUp && tier === 'mid' && ++good >= 5) { triedUp = true; setTier('high'); } } }
  function render({ dt, t, heroPos, covered = false, still = false }) {
    frame++; U.uTime.value = t; if (covered && frame % 8) return;           // a lesson fills the screen: let the phone rest
    renderer.info.reset(); if (!covered) watch(); const q = TIERS[tier]; stepParticles(Math.min(dt, .05), t);
    for (const c of movers) { const p = c.obj.position, on = c.obj.visible, k = on ? Math.max(.25, 1 - Math.max(0, p.y) * .32) : .001; _m.compose(_a.set(p.x, .034, p.z), _q.identity(), _b.set(c.size * k, 1, c.size * k)); shade.setMatrixAt(c.i, _m); } if (movers.length) shade.instanceMatrix.needsUpdate = true;
    if (beamOrigin) { beams.rotation.y = t * .32; beams.visible = beamLit > .01; for (const h of beams.children) { const a = beams.rotation.y + h.rotation.y; _a.set(Math.cos(a), 0, -Math.sin(a)); _b.copy(camera.position).sub(beamOrigin).setY(0).normalize(); h.userData.b.userData.k.value = h.userData.b.userData.base * beamLit * (1 - Math.min(1, Math.max(0, (Math.abs(_a.dot(_b)) - .55) / .35))); } }
    for (const c of city) { c.b.rotation.z = Math.sin(t * .22 + c.i * 1.9) * .34; c.b.userData.k.value = .05 + .25 * U.uStars.value * U.uBloom.value; c.b.visible = c.b.userData.k.value > .07; }
    U.uBack.value.copy(rim.position).normalize().transformDirection(camera.matrixWorldInverse); if (heroPos) waterU.uHero.value.copy(heroPos);
    camera.updateMatrixWorld(); if (frame % q.shadowEvery === 0 || first) renderer.shadowMap.needsUpdate = true; renderer.setRenderTarget(main); renderer.clear(); renderer.render(scene, camera);
    if (mirrorRT && (frame % q.every === 0 || !U.uReflOn.value)) { renderMirror(); U.uReflOn.value = 1; }   // drawn after the main view, used by the next one: the shadow map is always ready
    if (q.bloom) { bright.uniforms.t.value = main.texture; bright.uniforms.px.value.set(1 / main.width, 1 / main.height); pass(bright, b1);
      const go = (src, tmp) => { blur.uniforms.t.value = src.texture; blur.uniforms.d.value.set(1 / tmp.width, 0); pass(blur, tmp); blur.uniforms.t.value = tmp.texture; blur.uniforms.d.value.set(0, 1 / tmp.height); pass(blur, src); };
      go(b1, b2); blur.uniforms.t.value = b1.texture; blur.uniforms.d.value.set(1 / b3.width, 0); pass(blur, b4); blur.uniforms.t.value = b4.texture; blur.uniforms.d.value.set(0, 1 / b3.height); pass(blur, b3); go(b3, b4); }
    const v = grade.uniforms.uVel.value; curVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (q.blur && !reduced && !still && !first && heroPos && dt > 0) { _a.copy(heroPos).setY(0).applyMatrix4(prevVP); _b.copy(heroPos).setY(0).applyMatrix4(curVP); v.set(_b.x - _a.x, _b.y - _a.y).multiplyScalar(.5 * Math.min(2, (1 / 60) / dt) * 1.15); if (v.length() > .035) v.setLength(.035); if (v.length() < .0012) v.set(0, 0); } else v.set(0, 0);
    prevVP.copy(curVP); first = false; grade.uniforms.t.value = main.texture; grade.uniforms.b1.value = b1.texture; grade.uniforms.b2.value = b3.texture; grade.uniforms.uGlow.value = q.bloom ? mix(.62, .72, U.uBloom.value) : 0; grade.uniforms.uSeed.value = frame % 61; pass(grade, null);
  }
  renderer.domElement.addEventListener('webglcontextrestored', () => { bakeAll(); envMood = -1; const k = mood; mood = -1; setMood(k); applyTier(); });   // iOS drops the GPU when backgrounded
  applyTier(); setMood(0);

  return { water, dock, sky, plaster, shingle, wood, pbr, patch, grounded, glowThrough, flower, crown, batch, contact, contactFor, mirrored, burst, emit, dust, splash, petals, lampLight, lighthouseBeam, pools, setMood, setDim, render, toScreen:(x, y, z) => { const v = V3(x, y, z).project(camera); return [(v.x * .5 + .5) * innerWidth, (.5 - v.y * .5) * innerHeight]; },
    resize:applyTier, stats:() => { const r = { main:0, mirror:0 }; renderer.info.reset(); renderer.setRenderTarget(main); renderer.render(scene, camera); r.main = renderer.info.render.calls; if (mirrorRT) { renderer.info.reset(); renderMirror(); r.mirror = renderer.info.render.calls; } return r; }, palette:B, setBackdrop(tx) { skyU.uBg.value = tx; skyU.uHasBg.value = 1; }, setBeam(k) { beamLit = k; }, get tier() { return tier; }, get velocity() { return grade.uniforms.uVel.value.length(); } };
}
