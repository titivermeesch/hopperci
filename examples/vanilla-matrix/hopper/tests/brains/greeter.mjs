// A custom brain: greets every player that comes within 5 blocks, once.
export default function greeter(bot, options, api) {
  const greeted = new Set();
  const onTick = () => {
    for (const e of Object.values(bot.entities)) {
      if (e.type !== "player" || e === bot.entity || greeted.has(e.username)) continue;
      if (e.position.distanceTo(bot.entity.position) <= (options.range ?? 5)) {
        greeted.add(e.username);
        bot.chat(`${options.greeting ?? "hello"} ${e.username}`);
        api.log(`greeted ${e.username}`);
      }
    }
  };
  bot.on("physicsTick", onTick);
  return () => bot.removeListener("physicsTick", onTick);
}
