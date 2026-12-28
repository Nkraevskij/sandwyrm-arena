# Sandwyrm Arena

A cinematic 3D desert sandwyrm arena game built with Three.js.

## Features
- **Sculpted Barghan Desert & Real-Time Sand Carving**: Dynamic dune clipmap terrain with asymmetric wind ripples, quartz glints, raised sand banks, carved trenches, and traveling underground dive waves.
- **Volumetric 3D Haboob Sandstorm**: Raymarched volumetric sandstorm encircling the 540m arena with flying sand grains and a 7.5s survival timer.
- **Custom Procedural Skeletal Rider Animation**: 41-bone rigged rider with analytic 2-bone leg IK locked flush onto the moving worm armor, carving lean, and wind-whipped rope physics.
- **15 Intelligent AI Bots**: Active crystal seam feeding, predictive nose cut-off hunting (capped fairly at 2 player hunters), underground dives, kill-site feast memory, head-on collision dodging, and matching girth/length scaling.
- **Head-to-Tail Golden Dissolve Death**: Molten golden crack disintegration wave with sand bursts and dropped crystal trails for both the player and bots.
- **Controls**:
  - **PC**: `A / D` or `Arrows` to steer, `Space` to Surge, `Shift` to Drift, `S` to Dive, `C` to toggle Camera.
  - **Mobile**: Dedicated on-screen steering slider, `Dive`, `Surge`, split `Drift`, and Fullscreen toggle.

## Running Locally

```bash
node server.js
```

Then open `http://localhost:8080`.
