// Fixes for Mineflayer bugs that would make tests fail for reasons unrelated to the plugin.
// Each patch checks the packet shape, so it is a no-op on protocols that don't need it.

const GAME_MODES = ["survival", "creative", "adventure", "spectator"];

export function applyBotPatches(bot: any) {
  const client = bot._client;

  // playerChat can carry its chat type as an object; Mineflayer expects the number.
  client.prependListener("playerChat", (data: any) => {
    if (data?.type && typeof data.type === "object" && typeof data.type.chatType === "number") data.type = data.type.chatType;
  });

  // 1.21.3+ explosion: playerKnockback is a vector object; Mineflayer's physics expects the old fields.
  client.prependListener("explosion", (p: any) => {
    const k = p?.playerKnockback;
    if (k && typeof k === "object") {
      p.playerMotionX = k.x ?? 0;
      p.playerMotionY = k.y ?? 0;
      p.playerMotionZ = k.z ?? 0;
      delete p.playerKnockback;
    }
  });

  // 1.21.4 entity_velocity: `velocity: {x,y,z}` instead of velocityX/Y/Z, which turns knockback into NaN.
  client.prependListener("entity_velocity", (p: any) => {
    if (p?.velocity && p.velocityX === undefined) {
      p.velocityX = p.velocity.x;
      p.velocityY = p.velocity.y;
      p.velocityZ = p.velocity.z;
    }
  });

  // game_state_change may name the reason as a string; Mineflayer only handles the number.
  client.on("game_state_change", (p: any) => {
    if (p?.reason !== "change_game_mode") return;
    const mode = GAME_MODES[Math.round(p.gameMode)];
    if (mode && bot.game && bot.game.gameMode !== mode) {
      bot.game.gameMode = mode;
      bot.emit("game");
    }
  });

  // 1.21.2+: use_item carries a rotation the server applies; Mineflayer sends 0,0. Send the real aim.
  // Also never send a non-finite position (the server kicks for it); resend the last good one.
  const write = client.write.bind(client);
  let lastGood: { x: number; y: number; z: number } | null = null;
  client.write = (name: string, params: any) => {
    if (name === "use_item" && params?.rotation && bot.entity) {
      params.rotation = { x: ((Math.PI - bot.entity.yaw) * 180) / Math.PI, y: (-bot.entity.pitch * 180) / Math.PI };
    }
    if ((name === "position" || name === "position_look") && params) {
      if (![params.x, params.y, params.z].every(Number.isFinite)) {
        if (bot.entity) {
          bot.entity.velocity.set(0, 0, 0);
          if (lastGood) bot.entity.position.set(lastGood.x, lastGood.y, lastGood.z);
        }
        if (!lastGood) return undefined;
        params = { ...params, x: lastGood.x, y: lastGood.y, z: lastGood.z };
      } else lastGood = { x: params.x, y: params.y, z: params.z };
    }
    return write(name, params);
  };

  // 1.21.4: the server ignores item use until the client sends player_loaded; Mineflayer never does.
  const needsLoaded = () => {
    try {
      return !!bot.registry?.version?.[">="]?.("1.21.4");
    } catch {
      return false;
    }
  };
  const sendLoaded = () =>
    needsLoaded() &&
    setTimeout(() => {
      try {
        if (client.state === "play") client.write("player_loaded", {});
      } catch {
        // protocol without this packet
      }
    }, 250);
  client.on("login", sendLoaded);
  client.on("respawn", sendLoaded);
}
