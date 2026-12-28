# STUDIO STATUS — Harmony Harbor (Reventure)
_Last updated: 2026-12-28 · Live build: **v104** · Branch: `claude/laughing-volta-zjpVH`_
_Live URL: https://xolacreator.github.io/revi-star/ (GitHub Pages, auto-deploy on push)_

## What the product is right now
A web/PWA prototype (Three.js r184, vanilla JS, no build step) of a K-pop
magical-idol reading adventure for ages 5–7. One ~1,300-line module (`a1.js`)
drives a 3D harbor world + 2D overlay screens. Fully voiced with 378 ElevenLabs
clips (voiced-only content filter keeps unvoiced questions parked). 21
questions/day across 9 phonics skill types with difficulty progression.

## Systems shipped
| System | State |
|---|---|
| Visual identity | Claude Design flow 1b→2b→3c→4a: Concert title/challenge/star-check, Storybook transform, Aurora reward (v83–v86) |
| 3D world | `cinema.js` renderer (v100): procedural PBR surfaces, HDR sky per hour, reflecting sea, soft shadows, volumetric light, bloom + grade, automatic quality tiers. Lighthouse landmark, four themed buildings, trees, lamps, benches, planters |
| Cast presence | Rigged GLB hero + weekly guide + ambient idols (Mira/Zoey) with idle/dance/wave + voiced tap-greetings (v87) |
| Delight layer | All props tappable (pop+sparkle+chirp+haptic); sparkle burst + coach hop on correct answers (v80, v87) |
| Economy | Stars: +1/correct answer, +1/world sparkle. **Star Shop** (first enterable building): fireworks, 3 equip trails, plaza balloons, Twinkle's bow; purchases persist (v88) |
| Learning engine | 14 skills in 16 kinds of play, 21/day, difficulty ramp, voiced-only filter, adaptive hints/modeling, finger tracing |
| Voice pipeline | ElevenLabs premade cast; GitHub Action batch generation; quota-resilient partial commits |
| PWA | Service worker v88, network-first HTML/JS/CSS + `?v=` cache-busting (stale-CSS incident fixed) |

## Quality scores (honest, /10)
| Discipline | Score | One-line reason |
|---|---|---|
| Graphics — UI | 7.5 | Cohesive design system on every screen; missing bespoke icon art |
| Graphics — world | 6.5 | Real landmark + dressing; water flat, no interiors, primitive-built props |
| Gameplay | 7 | Door transitions, visible star rewards, mid-set pacing (v90); camera motion language still pending |
| Learning | 7 | Strong engine + voice; presentation still Q&A-shaped, needs story context |
| Audio | 7.5 | VO + music + full synth SFX palette + gentle ambience (v92); 4 skill types still quota-blocked |
| Performance | 7 | **70 draw calls measured** (?fps=1 overlay); install slimmed 2.0→1.2MB; device FPS still pending founder run |
| UX (age 5–7) | 7 | One-finger everything, voiced prompts; shop deny-state is text (readers only) |
| Code quality | 5 | Single 1,300-line module; legacy prototype files still shipped |

## Known risks
1. **No on-device profiling** — perf scores are estimates; iOS Safari is the target.
2. **Monolith `a1.js`** — merge/edit risk grows with every pass.
3. **June ElevenLabs quota exhausted** — new skill-type content stays parked until
   quota resets or plan upgraded; game remains fully voiced meanwhile.
4. **Untested-on-device NPC/shop flows** — headless-verified only; founder phone
   check pending.
5. **Save-shape drift** — `state.shop` added v88 with migration; future fields
   need the same discipline.

## Studio documents (2026-07-14 review)
Nine director reports in `docs/`: LearningEvolution · ArtDirectionRoadmap ·
GameplayEvolution · AudioBible · AtmosphereRoadmap · ChildDevelopmentNotes ·
TechnicalRoadmap · QAReport · AnalyticsPlan. Charters in `ai/agents/`.
Pass plan P1–P5 in `ai/PRODUCTION_BACKLOG.md` — awaiting founder approval.

## Founder workflow
Non-technical founder: plays builds on phone, pushes art via GitHub Desktop,
runs GitHub Actions (voice batches). All code/conversions happen in AI sessions.
Parent-gate passcode: 4-2-7. Hero name "Revi Star" (voiced "REH-vee").
