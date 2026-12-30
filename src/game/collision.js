import { getTerrainHeight } from '../world/terrain.js';

/**
 * Collision resolver for Sandwyrm Arena:
 * - Head vs other worm body => victim dies (scatters crystal line)
 *   (Jumping high off a dune crest OR diving deep under the sand lets you clear rival bodies!)
 * - Head vs sandstone rock  => victim dies (scatters crystal line)
 * - Own body never kills
 */
export function checkCollisions({ playerWorm, playerBody: cachedPlayerBody = null, botsSystem, rockObstacles, onPlayerDeath, onBotDeath, ignorePlayerDeath = false }) {
  const pState = playerWorm.state;
  const playerBody = pState.alive ? (cachedPlayerBody || playerWorm.getBodySamples()) : [];
  const bots = botsSystem.bots;

  // 1) Player head collisions (only while alive and not in start-screen preview)
  if (pState.alive && !ignorePlayerDeath) {
    const px = pState.x;
    const pz = pState.z;
    const pHeadR = pState.radius * 0.90;
    const airClearance = pState.isAirborne ? (pState.surfaceY - getTerrainHeight(px, pz)) : 0;
    const spawnProtected = (pState.spawnShield || 0) > 0;
    const canClearWorms = spawnProtected || (pState.diveDepth > 3.2) || (airClearance > 4.2);

    // Player head vs rocks (bypassed during 3s spawn protection!)
    if (!spawnProtected) {
      for (let i = 0; i < rockObstacles.length; i++) {
        const r = rockObstacles[i];
        const dx = px - r.x;
        const dz = pz - r.z;
        const hitDist = pHeadR * 0.65 + r.radius * 0.82;
        if (dx * dx + dz * dz < hitDist * hitDist) {
          onPlayerDeath('Crushed against a sandstone outcrop');
          return;
        }
      }
    }

    // Player head vs bot bodies (bypassed when jumping high over, diving deep under, OR when the bot itself is underground!)
    if (!canClearWorms) {
      for (let bi = 0; bi < bots.length; bi++) {
        const bot = bots[bi];
        if (!bot.alive || (bot.diveDepth || 0) > 2.4) continue;
        const samples = bot.bodySamples;
        for (let k = 0; k < samples.length; k++) {
          const s = samples[k];
          const dx = px - s.x;
          const dz = pz - s.z;
          const hitDist = pHeadR + s.radius * 0.78;
          if (dx * dx + dz * dz < hitDist * hitDist) {
            onPlayerDeath(`Collided with ${bot.name}`);
            return;
          }
        }
      }
    }
  }

  // 2) Bot head collisions (vs rocks, player body, other bots)
  for (let bi = 0; bi < bots.length; bi++) {
    const bot = bots[bi];
    if (!bot.alive) continue;
    const bx = bot.x;
    const bz = bot.z;
    const bHeadR = bot.radius * 0.86;
    let died = false;
    let killedByPlayer = false;

    // Bot head vs rocks (bypassed during brief spawn/respawn protection!)
    const botSpawnProtected = (bot.spawnShield || 0) > 0;
    const botAirClearance = bot.isAirborne ? (bot.surfaceY - getTerrainHeight(bx, bz)) : 0;
    const botCanClearWorms = botSpawnProtected || (bot.diveDepth || 0) > 2.4 || (botAirClearance > 4.2);
    if (!botSpawnProtected) {
      for (let i = 0; i < rockObstacles.length; i++) {
        const r = rockObstacles[i];
        const dx = bx - r.x;
        const dz = bz - r.z;
        const hitDist = bHeadR * 0.65 + r.radius * 0.80;
        if (dx * dx + dz * dz < hitDist * hitDist) {
          died = true;
          break;
        }
      }
    }

    // Bot head vs player body (bypassed if either worm is diving, jumping high, OR has spawn shield!)
    if (!died && pState.alive && (pState.spawnShield || 0) <= 0 && !botCanClearWorms && (pState.diveDepth || 0) <= 2.4) {
      for (let k = 0; k < playerBody.length; k++) {
        const s = playerBody[k];
        const dx = bx - s.x;
        const dz = bz - s.z;
        const hitDist = bHeadR + s.radius * 0.78;
        if (dx * dx + dz * dz < hitDist * hitDist) {
          died = true;
          killedByPlayer = true;
          break;
        }
      }
    }

    // Bot head vs other bots' bodies (bypassed if either bot is diving/jumping; slightly softer margin for new thick worms!)
    if (!died && !botCanClearWorms) {
      for (let oi = 0; oi < bots.length; oi++) {
        if (oi === bi || !bots[oi].alive || (bots[oi].diveDepth || 0) > 2.4) continue;
        const other = bots[oi].bodySamples;
        for (let k = 0; k < other.length; k++) {
          const s = other[k];
          const dx = bx - s.x;
          const dz = bz - s.z;
          const hitDist = bHeadR + s.radius * 0.66;
          if (dx * dx + dz * dz < hitDist * hitDist) {
            died = true;
            break;
          }
        }
        if (died) break;
      }
    }

    if (died) {
      onBotDeath(bot, killedByPlayer);
    }
  }
}
